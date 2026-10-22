import {test,expect,vi} from 'vitest';import {mkdtempSync,rmSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {LlmLogStore} from '../../src/features/logs/store';
test('log lists use persisted summaries without loading image payloads after restart',()=>{
 const root=mkdtempSync(join(tmpdir(),'mk-log-summary-'));try{const store=new LlmLogStore(root),id=store.start({provider:'P',model:'m',endpoint:'http://localhost',context:{mode:'I2VA'},request:{messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,'+'A'.repeat(1000000)}}]}]}});store.finish(id,{status:'succeeded',response:{ok:true}});
 expect(readFileSync(join(root,id+'.json.summary.json'),'utf8').length).toBeLessThan(2000);const reopened=new LlmLogStore(root),get=vi.spyOn(reopened,'get');expect(reopened.list().items[0]).toMatchObject({id,status:'succeeded'});expect(reopened.list().items[0]).not.toHaveProperty('request');expect(get).not.toHaveBeenCalled();expect(reopened.get(id).request).toHaveProperty('messages');
 }finally{rmSync(root,{recursive:true,force:true});}
});
