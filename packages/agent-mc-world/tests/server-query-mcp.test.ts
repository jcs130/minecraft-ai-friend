import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, it, vi } from 'vitest';
import { SERVER_QUERY_RECEIPT_TOOL, ServerQueryLane, serverQueryTool, type ServerQueryDefinition } from '../core/server-query.ts';
import type { ToolDef } from '../src/contracts/host.ts';
import { PROTOCOL } from '../src/contracts/protocol.ts';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';

it('keeps the SDK call ID distinct from an immediate reply across compact MCP and refuses a local miss without replay',async()=>{
  const lane=new ServerQueryLane();
  const payload={ready:true, quantity:0, details:null, description:'原始服务器文本 control.requestId'};
  const definitions:ServerQueryDefinition[]=[{id:'status',description:'Read status',command:()=>'/fixture status',
    matchReply:text=>text==='ok'?{ok:true,data:payload}:null}];
  const send=vi.fn(()=>{lane.receive('ok','fixture','Reader');});
  const tools:ToolDef[]=[
    {...serverQueryTool(definitions),name:'mymc_query',handler:async args=>lane.callAndWait(args,definitions,
      {generation:'fixture',username:'Reader',send})},
    {...SERVER_QUERY_RECEIPT_TOOL,name:'mymc_query_receipt',handler:async args=>lane.readReceipt(args)},
  ];
  const dir=await mkdtemp(join(tmpdir(),'mc-query-mcp-'));
  const runtime=new MinecraftAgentClient({dataDir:dir,log:nullLogger(),
    cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),host:'fixture.invalid',username:'Reader'}},
    {id:'fixture',tools:()=>tools,envPromptVars:()=>null,async start(){},async stop(){}},
    {profile:'fixture',toolPrefix:'mymc'});
  const server=createMinecraftMcpServer(runtime,'fixture',{catalog:'compact'});
  const client=new Client({name:'query-reader',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  try{
    await runtime.connect();await server.connect(a);await client.connect(b);
    const catalog=await client.listTools();
    for(const {name} of tools) {
      const description=catalog.tools.find(t=>t.name===name)?.description;
      expect(description).toContain('data.requestId');
      expect(description).toContain('control.requestId');
    }
    const controlId='run:call_status';
    const direct=CallToolResultSchema.parse(await client.callTool({
      name:'mymc_query',arguments:{query:'status'},_meta:{[PROTOCOL]:{requestId:controlId}},
    }));
    const receipt=direct.structuredContent?.data;
    if(!receipt||typeof receipt!=='object'||!('requestId' in receipt)||typeof receipt.requestId!=='string')
      throw Error('Missing query data.requestId');
    expect(receipt).toMatchObject({phase:'replied',reply:{ok:true,data:payload},goal_completed:false});
    expect(receipt).not.toHaveProperty('next_safe_read');
    expect(direct.structuredContent?.control).toMatchObject({requestId:controlId});
    expect(receipt.requestId).not.toBe(controlId);
    const text=String(direct.structuredContent?.text);
    expect(direct.content).toEqual([{type:'text',text}]);
    expect(text).toContain('完整结果勿重查或重发');
    expect(JSON.parse(text.slice(text.indexOf('\n')+1))).toEqual(receipt);
    const read=async(requestId:string)=>CallToolResultSchema.parse(await client.callTool({
      name:'mymc_query_receipt',arguments:{requestId},
    }));
    const miss=await read(controlId);
    expect(miss.structuredContent?.data).toMatchObject({requestId:controlId,found:false,requestedQuerySent:false,outcomeUnknown:true});
    expect(miss.structuredContent?.data).not.toHaveProperty('reply');
    expect(miss.structuredContent?.data).not.toHaveProperty('next_safe_read');
    expect(miss.structuredContent?.text).toMatch(/本地.*未向服务器发送命令.*data\.requestId.*control\.requestId/);
    const original=await read(receipt.requestId);
    expect(original.structuredContent?.data).toEqual(receipt);
    expect(send).toHaveBeenCalledOnce();
  }finally{
    await client.close();await server.close();await runtime.disconnect();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
});
