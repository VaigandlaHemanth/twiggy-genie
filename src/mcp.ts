import {createMcpHandler,McpServer} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import type {Request,Response} from 'express';
import type {Actor} from './auth.js';
import type {Db} from './db.js';
import {commerceTools,menuTool} from './tools.js';
import {requestOrigin} from './hosting.js';

export async function serveMcp(db:Db,actor:Actor,req:Request,res:Response){
  const handler=createMcpHandler(()=>{
    const server=new McpServer({name:'twiggy-genie',version:'1.0.0'});
    server.registerTool(menuTool.name,{
      description:menuTool.description,inputSchema:menuTool.inputSchema,outputSchema:menuTool.outputSchema,
      annotations:{readOnlyHint:true,openWorldHint:false},
    },async input=>{
      const result=await menuTool.invoke(db,actor,input);
      return {structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]};
    });
    for(const tool of commerceTools) server.registerTool(tool.name,{
      description:tool.description,inputSchema:tool.inputSchema,outputSchema:tool.outputSchema,
      annotations:{readOnlyHint:tool.readOnly??false,openWorldHint:false,
        ...(!tool.readOnly?{destructiveHint:['set_cart_item','place_order','cancel_order'].includes(tool.name),
          idempotentHint:['set_cart_item','place_order','cancel_order'].includes(tool.name)}:{})},
    },async(input:unknown)=>{
      const result=tool.outputSchema.parse(await tool.run(db,actor,input));
      if(actor.scope==='interactive' && tool.name==='preview_order' && result.status==='ok' && result.preview_id){
        result.approval_url=requestOrigin(req)+'/#review/'+result.preview_id;
      }
      return {structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]};
    });
    return server;
  });
  try{await toNodeHandler(handler)(req,res,req.body);}
  finally{await handler.close();}
}
