import type {z} from 'zod';
import {addInput,cartInput,viewCartInput,previewInput,placeInput,addToCart,setCartItem,viewCart,previewOrder,placeOrder,commerceOutput} from './commerce.js';
import {getMenu,menuInput,menuOutput,searchInput,searchOutput,searchRestaurants} from './catalogue.js';
import {orderInput,orderOutput,trackOrder,cancelOrder} from './orders.js';
import type {Db} from './db.js';
import type {Actor} from './auth.js';
export const menuTool={
  name:'get_menu',
  description:'List profile-compatible menu dishes in the user’s city. Prices are in paise. This tool does not mutate the cart.',
  inputSchema:menuInput,outputSchema:menuOutput,
  async invoke(db:Db,actor:Actor,input:unknown){
    return menuOutput.parse(await getMenu(db,actor.profile,menuInput.parse(input)));
  },
};


type CommerceTool={name:string;description:string;inputSchema:z.ZodObject;readOnly?:boolean;outputSchema?:z.ZodObject;run:(db:Db,actor:Actor,input:unknown)=>Promise<unknown>};
const definitions:CommerceTool[]=[
  {name:'search_restaurants',description:'Find open restaurants and eligible dishes in your city. Prices are in paise; ETA is simulated prep plus travel from the city centre. Returns up to three matching dishes per restaurant.',inputSchema:searchInput,outputSchema:searchOutput,readOnly:true,run:(db,actor,input)=>searchRestaurants(db,actor.profile,input)},
  {name:'track_order',description:'Read the current simulated lifecycle state for your own order.',inputSchema:orderInput,outputSchema:orderOutput,readOnly:true,run:trackOrder},
  {name:'cancel_order',description:'Cancel your simulated order before dispatch. Ask the user before calling. A repeated cancellation returns the same result.',inputSchema:orderInput,outputSchema:orderOutput,run:cancelOrder},
  {name:'add_to_cart',description:'Add an eligible dish and increment its quantity.',inputSchema:addInput,run:addToCart},
  {name:'view_cart',description:'Read the current caller’s cart, lines and total.',inputSchema:viewCartInput,readOnly:true,run:viewCart},
  {name:'set_cart_item',description:'Set a dish quantity in the cart. Zero removes it.',inputSchema:cartInput,run:setCartItem},
  {name:'preview_order',description:'Price the current cart and return a confirmation ID. Optional confirm_high_value_preview_id acknowledges a previously requested additional confirmation on the simulated grader path.',inputSchema:previewInput,run:previewOrder},
  {name:'place_order',description:'Place a simulated order with a valid confirmation_id. Ask the user to confirm the quote before calling; higher values may require another confirmation.',inputSchema:placeInput,run:placeOrder},
];

export const commerceTools=definitions.map(tool=>({...tool,outputSchema:tool.outputSchema??commerceOutput}));
