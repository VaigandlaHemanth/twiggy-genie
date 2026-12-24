param([string]$Archive)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\data'
$dest = Join-Path $root 'twiggy_genie_v1'
New-Item -ItemType Directory -Force -Path $root | Out-Null
if (!$Archive) {
    $Archive = Join-Path $root 'twiggy_genie_v1.zip'
    if (!(Test-Path -LiteralPath $Archive)) {
        $part = Join-Path $root ('download-' + [guid]::NewGuid() + '.part')
        try {
            if (!$env:TWIGGY_DATA_URL -or ([uri]$env:TWIGGY_DATA_URL).Scheme -ne 'https') {
                throw 'Supply the authorized v1 ZIP via -Archive or set TWIGGY_DATA_URL to the private HTTPS download URL.'
            }
            Invoke-WebRequest -UseBasicParsing -Uri $env:TWIGGY_DATA_URL -OutFile $part -TimeoutSec 60
            Move-Item -LiteralPath $part -Destination $Archive
        } finally {
            if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part }
        }
    }
}
$expected = 'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f'
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $expected) {
    throw 'Dataset checksum differs from the v1 specification. Check the archive before continuing.'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
try {
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($name in 'dishes.json','restaurants.json','intents.json') {
        $entry = @($zip.Entries | Where-Object Name -eq $name)
        if ($entry.Count -ne 1) {throw "Expected one $name"}
        $target = Join-Path $dest $name
        if (Test-Path -LiteralPath $target) { Write-Output "Keeping existing $name"; continue }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry[0], $target)
    }
} finally { $zip.Dispose() }
Write-Output "Verified archive. Catalogue directory is $dest"
