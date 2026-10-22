import {test,expect} from '@playwright/test';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {launchDesktop} from './helpers/desktop';
test('video template dialog saves only to that video and save-as is reusable',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mk-e2e-presets-')),app=await launchDesktop(root);
 try{const page=await app.firstWindow();await page.evaluate(async()=>{const api=window.studio,ok=(r:any)=>{if(!r.ok)throw Error(r.error.message);return r.value;},p=ok(await api.projects.create({name:'模板测试'}));ok(await api.videos.create({projectId:p.id,title:'A',productionMode:'continuous'}));ok(await api.videos.create({projectId:p.id,title:'B',productionMode:'continuous'}));});await page.reload();
 await page.getByRole('button',{name:'编辑创意展开模板',exact:true}).click();await expect(page.getByText('仅对当前视频有效',{exact:true})).toBeVisible();await page.getByLabel('系统提示词模板',{exact:true}).fill('当前视频的创意规则');await page.getByRole('button',{name:'保存到当前视频',exact:true}).click();
 const configs=await page.evaluate(async()=>{const ok=(r:any)=>r.value,projects=ok(await window.studio.projects.list()),videos=ok(await window.studio.videos.list({projectId:projects[0].id}));return Promise.all(videos.map(async(v:any)=>({title:v.title,config:ok(await window.studio.videoPrompts.get({videoId:v.id}))})));});
 expect(configs[0].config.bundle.operations['continuous:idea'].systemPrompt).toBe('当前视频的创意规则');expect(configs[1].config.bundle.operations['continuous:idea'].systemPrompt).not.toBe('当前视频的创意规则');
 await page.getByRole('button',{name:'另存为提示词模板',exact:true}).click();await page.getByLabel('模板名称',{exact:true}).fill('我的持续镜头规则');await page.getByRole('button',{name:'保存新模板',exact:true}).click();
 const saved=await page.evaluate(async()=>{const r=await window.studio.promptPresets.list({productionMode:'continuous'});return r.ok?r.value.find(p=>p.name==='我的持续镜头规则'):undefined;});expect(saved).toBeTruthy();
 }finally{await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>1;}).catch(()=>{});await app.close();rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
});
