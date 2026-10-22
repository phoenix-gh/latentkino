import {test,expect} from 'vitest';import {mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openDatabase} from '../../src/storage/database';import {ProjectService} from '../../src/features/projects/service';import {PromptPresetService} from '../../src/features/prompts/preset-service';import {ContinuousAuthoringService} from '../../src/features/continuous/authoring';import {AssetService} from '../../src/features/assets/service';
test('text-only first request has no image dependency, preview matches request and stale template response is preserved',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mk-ca-')),db=openDatabase(join(root,'db.sqlite'));
 try{const projects=new ProjectService(db),p=projects.create({name:'P'}),v=projects.createVideo({projectId:p.id,title:'C',brief:'森林小路持续向前',productionMode:'continuous'}),presets=new PromptPresetService(db),config=presets.initializeVideo(v.id);
 db.put('workflow','wf',{enabled:true,outputType:'video',modes:['T2VA'],promptProfileId:'h3'});
 let captured:any;let release:((x:string)=>void)|undefined;
 const author=new ContinuousAuthoringService(db,projects,{resolveModel:()=>({provider:{},model:{}})} as any,{generate:async(_p:any,_m:any,m:any)=>{captured=m;return await new Promise<string>(r=>release=r);}} as any,new AssetService(db,join(root,'media')),presets);
 const input={videoId:v.id,operation:'continuous:first' as const,workflowId:'wf',segmentId:projects.workspace(v.id).segments[0].id};
 const preview=await author.preview(input),pending=author.generate(input);await new Promise(r=>setTimeout(r,10));
 expect(captured).toEqual(preview.messages);expect(JSON.stringify(captured)).toContain('T2VA');expect(captured.every((m:any)=>typeof m.content==='string')).toBe(true);
 presets.saveOperation({videoId:v.id,operation:'continuous:first',systemPrompt:'新规则',taskPrompt:'{{context_json}}',expectedRevision:config.revision});
 release!(JSON.stringify({zh:'沿路前行',en:'Move forward along the trail.'}));const response=await pending;
 expect(response.applied).toBe(false);expect(db.list('authoring_response',v.id)).toHaveLength(1);expect(projects.workspace(v.id).segments[0].prompts.en).toBe('');
 }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
