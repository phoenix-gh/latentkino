import { app,BrowserWindow,Menu,ipcMain,protocol,dialog,safeStorage } from 'electron';
import { join } from 'node:path';
import { mkdirSync,existsSync,readFileSync,writeFileSync,appendFileSync,createReadStream,statSync,constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import squirrelStartup from 'electron-squirrel-startup';
import { Readable } from 'node:stream';
import { createRunnerHost } from './main/runner-host';
import { isAllowedMethod } from './shared/api';
protocol.registerSchemesAsPrivileged([{scheme:'studio-media',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
if(process.env.MK_STUDIO_DATA)app.setPath('userData',process.env.MK_STUDIO_DATA);
const single=!squirrelStartup&&app.requestSingleInstanceLock();if(!single)app.quit();
let window:BrowserWindow|undefined,host:ReturnType<typeof createRunnerHost>|undefined;
app.on('second-instance',()=>{window?.show();window?.focus();});
app.whenReady().then(async()=>{
  if(!single)return;
  Menu.setApplicationMenu(null);
  const root=app.getPath('userData');mkdirSync(root,{recursive:true});const vault=join(root,'vault.key');
  if(!safeStorage.isEncryptionAvailable())throw new Error('系统凭据加密暂不可用，请重新登录 Windows 后再试。');
  let key:string;if(existsSync(vault))key=safeStorage.decryptString(readFileSync(vault));else{key=randomBytes(32).toString('hex');writeFileSync(vault,safeStorage.encryptString(key));}
  host=createRunnerHost({dbPath:join(root,'studio.sqlite'),mediaRoot:join(app.getPath('videos'),'MK Video Studio'),toolsDir:app.isPackaged?join(process.resourcesPath,'media-tools'):join(app.getAppPath(),'resources','media-tools'),key},event=>window?.webContents.send('studio:event',event));
  await host.ready;
  protocol.handle('studio-media',async request=>{
    try{const id=new URL(request.url).pathname.slice(1);const result=await host!.request('_files.resolve',{id});if(!result.ok)return new Response('Not found',{status:404});
      const {path,file}=result.value,size=statSync(path).size,range=request.headers.get('range');let start=0,end=size-1,status=200;
      if(range){const match=/^bytes=(\d+)-(\d*)$/.exec(range);if(!match)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end;status=206;if(start>end||start>=size)return new Response(null,{status:416});}
      const headers:Record<string,string>={'Content-Type':file.mime,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Cache-Control':'private, max-age=3600'};if(status===206)headers['Content-Range']=`bytes ${start}-${end}/${size}`;
      return new Response(request.method==='HEAD'?null:Readable.toWeb(createReadStream(path,{start,end})) as any,{status,headers});
    }catch{return new Response('Not found',{status:404});}
  });
  window=new BrowserWindow({width:1680,height:1010,minWidth:1100,minHeight:740,title:'MK Video Studio',backgroundColor:'#0d151d',show:false,webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
  const logStartup=(event:string,details:unknown)=>{try{appendFileSync(join(root,'startup.log'),JSON.stringify({time:new Date().toISOString(),event,details})+'\n');}catch{}};
  window.once('ready-to-show',()=>{if(process.env.MK_STUDIO_TEST!=='1')window?.show();});
  window.webContents.on('did-fail-load',(_event,code,description,_url,isMainFrame)=>{if(isMainFrame)logStartup('page-load-failed',{code,description});});
  window.webContents.on('render-process-gone',(_event,details)=>{logStartup('renderer-exited',details);dialog.showErrorBox('界面进程已退出','请重新打开应用。错误原因已写入启动日志，项目和设置仍保留。');});
  window.webContents.on('preload-error',(_event,_path,error)=>logStartup('preload-failed',{message:error.message}));
  window.webContents.on('will-prevent-unload',event=>{if(!window||window.isDestroyed())return;const choice=dialog.showMessageBoxSync(window,{type:'question',title:'尚有未保存修改',message:'当前内容尚未保存。继续编辑，或放弃修改并离开？',buttons:['继续编辑','放弃修改并离开'],defaultId:0,cancelId:0,noLink:true});if(choice===1)event.preventDefault();});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());
  ipcMain.handle('studio:request',async(event,method:unknown,input:any)=>{
    if(event.sender!==window?.webContents||event.senderFrame!==window.webContents.mainFrame||!isAllowedMethod(method))return {ok:false,error:{code:'INVALID_COMMAND',message:'不支持的操作。'}};
    if(method==='assets.import'){const selection=await dialog.showOpenDialog(window!,{title:'导入参考素材',properties:['openFile'],filters:[{name:'图片',extensions:['png','jpg','jpeg','webp','gif']}]});if(selection.canceled)return {ok:true,value:null};input={assetId:input.assetId,path:selection.filePaths[0]};}
    if(method==='editing.import'){const selection=await dialog.showOpenDialog(window!,{title:input.kind==='audio'?'导入音乐或音效':'导入视频',properties:['openFile'],filters:[input.kind==='audio'?{name:'音频',extensions:['mp3','wav','m4a','aac','ogg','flac']}:{name:'视频',extensions:['mp4','webm','mov','mkv']}]});if(selection.canceled)return {ok:true,value:null};input={videoId:input.videoId,kind:input.kind,path:selection.filePaths[0]};}
    if(method==='system.chooseMediaRoot'){const selection=await dialog.showOpenDialog(window!,{title:'选择媒体存储目录',properties:['openDirectory','createDirectory']});if(selection.canceled)return {ok:true,value:null};input={path:selection.filePaths[0]};}
    if(method==='media.saveAs'){try{const source=await host!.request('_files.resolve',{id:input.fileId});if(!source.ok)return source;const extension=source.value.path.split('.').at(-1);const selected=await dialog.showSaveDialog(window!,{title:'导出媒体文件',defaultPath:`MK-Video-${Date.now()}.${extension}`});if(selected.canceled||!selected.filePath)return {ok:true,value:null};await copyFile(source.value.path,selected.filePath,constants.COPYFILE_EXCL);return {ok:true,value:{path:selected.filePath}};}catch{return {ok:false,error:{code:'EXPORT_FAILED',message:'未能导出，请选择可写目录和一个未使用的文件名。'}};}}
    return host!.request(method,input);
  });
  if(MAIN_WINDOW_VITE_DEV_SERVER_URL)await window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);else await window.loadFile(join(__dirname,`../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
}).catch(error=>{dialog.showErrorBox('MK Video Studio 启动失败',String(error));app.quit();});
let quitting=false;
app.on('window-all-closed',()=>app.quit());app.on('before-quit',event=>{if(!host||quitting)return;event.preventDefault();if(window&&!window.isDestroyed()){window.close();return;}quitting=true;void Promise.race([host.request('_shutdown'),new Promise(r=>setTimeout(r,1500))]).finally(()=>{host?.close();app.quit();});});
