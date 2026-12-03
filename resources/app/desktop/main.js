'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {NativeAdapter}=require('./native-adapter');
const {RootRegistry}=require('./root-registry');
const {createIpcController}=require('./ipc-controller');
const {RealAnalysisEngine}=require('./analysis-engine');
const {AnalysisSessionStore}=require('./analysis-session-store');
const {IgnoreStore}=require('./ignore-store');
const Core=require('../core.js');
const {buildReportHtml}=require('./pdf-report');
const os=require('node:os');
function createMainRuntime({app,BrowserWindow,ipcMain,dialog,shell,Adapter=NativeAdapter,AnalysisEngine=RealAnalysisEngine,helperPath=path.join(__dirname,'..','native','FolderAnalyzer.NativeHelper.exe'),logger=console}){
  const adapter=new Adapter(helperPath),registry=new RootRegistry({releaseRoot:token=>adapter.releaseRoot(token)}),sessionStore=new AnalysisSessionStore(),schemaReports=new Map();
  // Report PDF: the HTML built by pdf-report.js (escaped, no script) is written to a private
  // temp file, loaded in a hidden sandboxed window with JavaScript disabled and printed with
  // webContents.printToPDF. The temp folder is always removed afterwards.
  async function renderReportPdf(reportEntry){
   const dir=await fs.mkdtemp(path.join(os.tmpdir(),'folder-analyzer-report-'));let win=null;
   try{
    const file=path.join(dir,'report.html');
    await fs.writeFile(file,buildReportHtml(reportEntry.report,reportEntry.meta),'utf8');
    win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    await win.loadFile(file);
    return await win.webContents.printToPDF({pageSize:'A4',printBackground:true,displayHeaderFooter:true,headerTemplate:'<span></span>',footerTemplate:'<div style="width:100%;font-size:7pt;color:#6b7280;text-align:center;font-family:Segoe UI,Arial">Pagina <span class="pageNumber"></span> di <span class="totalPages"></span></div>',margins:{top:0.5,bottom:0.6,left:0.45,right:0.45}});
   }finally{if(win&&!win.isDestroyed())win.destroy();await fs.rm(dir,{recursive:true,force:true}).catch(()=>{})}
  }
  // Diagnostica temporanea: registra su file i dettagli completi (non filtrati) di ogni
  // operazione di analisi/allineamento fallita, per capire quale errore nativo si nasconde
  // dietro un codice OPERATION_FAILED generico mostrato nell'interfaccia. Non influisce sul
  // comportamento dell'app né sui messaggi mostrati all'utente: è solo un file di log locale.
  let diagnosticLogPath=null;
  try{diagnosticLogPath=path.join(app.getPath('userData'),'diagnostics.log')}catch{}
  const diagnosticLog=diagnosticLogPath?record=>{fs.appendFile(diagnosticLogPath,JSON.stringify(record)+'\n','utf8').catch(()=>{})}:()=>{};
  // Persists the per-job whitelist of "extra" folders the user has told the app to stop
  // flagging ("Ignora"). Same userData folder as diagnostics.log; best-effort like it.
  let ignoreStorePath=null;
  try{ignoreStorePath=path.join(app.getPath('userData'),'ignored-extras.json')}catch{}
  const ignoreStore=ignoreStorePath?new IgnoreStore(ignoreStorePath):null;
  const registerRoot=registry.register.bind(registry),invalidateWindowRoots=registry.invalidateWindow.bind(registry),invalidateAllRoots=registry.invalidateAll.bind(registry);
  registry.register=async input=>{const descriptor=await registerRoot(input);sessionStore.invalidateOwner(input);schemaReports.delete(`${input.windowId}\0${input.senderId}`);return descriptor};
  registry.invalidateWindow=async id=>{sessionStore.invalidateWindow(id);for(const key of schemaReports.keys())if(key.startsWith(`${id}\0`))schemaReports.delete(key);return invalidateWindowRoots(id)};
  registry.invalidateAll=async()=>{sessionStore.invalidateAll();schemaReports.clear();return invalidateAllRoots()};
  let drain=Promise.resolve(),shuttingDown=false,closeStarted=false,teardownCompleted=false,allowFinalQuit=false,shutdownPromise=null,quitRequested=false;
  const lifecycleErrors=[],windowCleanups=new WeakMap(),windowListeners=new WeakMap(),boundWindows=new Set();
  const recordError=(stage,error)=>{const entry=Object.freeze({stage,message:error&&error.message?error.message:String(error)});lifecycleErrors.push(entry);try{logger.error(`[lifecycle:${stage}] ${entry.message}`)}catch{}return entry};
  const serial=work=>{const result=drain.then(work,work);drain=result.catch(()=>{});return result};
  const consume=(promise,stage)=>{promise.catch(error=>recordError(stage,error));return promise};
  const ownerOf=event=>{const senderId=String(event.sender.id),win=BrowserWindow.fromWebContents(event.sender);if(!win||win.isDestroyed())throw Object.assign(Error('INVALID_WINDOW'),{code:'INVALID_WINDOW'});return{windowId:String(win.id),senderId,win}};
  const resolveSelection=(event,selectionId)=>registry.resolveInternal(selectionId,ownerOf(event));
  const analysisEngine=new AnalysisEngine({registry,adapter,Core,ignoreStore}),analyze=analysisEngine.analyze.bind(analysisEngine);
  analysisEngine.analyze=async(context,hooks)=>{const outcome=await analyze(context,hooks),key=`${context.owner.windowId}\0${context.owner.senderId}`;if(outcome.publicReport.status==='completed')schemaReports.set(key,Object.freeze({ownerKey:key,report:outcome.publicReport,meta:{targetName:context.target&&context.target.displayName||'',templateName:context.template&&context.template.displayName||'',date:new Date()},generation:Symbol()}));else schemaReports.delete(key);return outcome};
  const ipcController=createIpcController({ipcMain,BrowserWindow,adapter,registry,analysisEngine,sessionStore,diagnosticLog,ignoreStore,shell});
  ipcMain.handle('folder-analyzer:select-root',async(event,request)=>{if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).length!==1||!['template','target','pdf-report'].includes(request.role))throw Object.assign(Error('INVALID_SELECTION_ROLE'),{code:'INVALID_SELECTION_ROLE'});const role=request.role,initialOwner=ownerOf(event);if(shuttingDown)throw Object.assign(Error('APP_SHUTTING_DOWN'),{code:'APP_SHUTTING_DOWN'});ipcController.assertWindowIdle(initialOwner.windowId);if(role==='pdf-report'){const ownerKey=`${initialOwner.windowId}\0${initialOwner.senderId}`,reportEntry=schemaReports.get(ownerKey);if(!reportEntry)throw Object.assign(Error('NO_ANALYSIS_SESSION'),{code:'NO_ANALYSIS_SESSION'});const safeName=String(reportEntry.meta.targetName||'analisi').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,80),saved=await dialog.showSaveDialog(initialOwner.win,{title:'Salva report PDF',defaultPath:'Report FolderAnalyzer - '+safeName+'.pdf',filters:[{name:'PDF',extensions:['pdf']}],properties:['showOverwriteConfirmation']});if(saved.canceled||!saved.filePath)return{status:'cancelled'};const currentOwner=ownerOf(event);if(`${currentOwner.windowId}\0${currentOwner.senderId}`!==reportEntry.ownerKey||schemaReports.get(ownerKey)!==reportEntry)throw Object.assign(Error('STALE_ANALYSIS_SESSION'),{code:'STALE_ANALYSIS_SESSION'});await fs.writeFile(saved.filePath,await renderReportPdf(reportEntry));return{status:'saved',fileName:path.basename(saved.filePath)}}const result=await dialog.showOpenDialog({properties:['openDirectory']});if(result.canceled)return null;return serial(async()=>{if(shuttingDown)throw Object.assign(Error('APP_SHUTTING_DOWN'),{code:'APP_SHUTTING_DOWN'});const owner=ownerOf(event);ipcController.assertWindowIdle(owner.windowId);const rootPath=result.filePaths[0];let nativeToken;try{nativeToken=await adapter.probeRoot(rootPath)}catch(error){try{diagnosticLog({ts:new Date().toISOString(),mode:'select-root',role,message:error&&error.message,code:error&&error.code,semanticCode:error&&error.semanticCode,operation:error&&error.operation,diagnostics:error&&error.diagnostics,stack:error&&error.stack})}catch{}throw error}let handedOff=false;try{if(shuttingDown)throw Object.assign(Error('APP_SHUTTING_DOWN'),{code:'APP_SHUTTING_DOWN'});ipcController.assertWindowIdle(owner.windowId);handedOff=true;return await registry.register({rootPath,nativeToken,role,...owner})}catch(error){if(!handedOff)try{await adapter.releaseRoot(nativeToken)}catch(releaseError){recordError('release-raced-selection',releaseError)}throw error}})});
  const unbindWindow=win=>{const listeners=windowListeners.get(win);if(listeners){win.removeListener('close',listeners.onClose);win.removeListener('closed',listeners.onClosed);windowListeners.delete(win)}boundWindows.delete(win)};
  function cleanupWindow(win){if(windowCleanups.has(win))return windowCleanups.get(win);const promise=shuttingDown?shutdown():serial(async()=>{await ipcController.drainWindow(win.id);try{await registry.invalidateWindow(win.id)}catch(error){recordError('invalidate-window',error)}finally{unbindWindow(win)}});windowCleanups.set(win,promise);consume(promise,'window-cleanup');return promise}
  function bindWindow(win){if(windowListeners.has(win))return;const onClose=event=>{if(!win.isDestroyed())event.preventDefault();const finish=cleanupWindow(win).then(()=>{if(!win.isDestroyed())win.destroy()},error=>{recordError('window-destroy',error);if(!win.isDestroyed())win.destroy()});consume(finish,'window-close')},onClosed=()=>{consume(cleanupWindow(win),'window-closed')};windowListeners.set(win,{onClose,onClosed});boundWindows.add(win);win.on('close',onClose);win.on('closed',onClosed)}
  function shutdown(){if(shutdownPromise)return shutdownPromise;shuttingDown=true;shutdownPromise=serial(async()=>{await ipcController.shutdown();try{await registry.invalidateAll()}catch(error){recordError('invalidate-all',error)}if(!closeStarted){closeStarted=true;try{await adapter.close()}catch(error){recordError('adapter-close',error)}}for(const win of [...boundWindows])unbindWindow(win);ipcController.dispose();if(typeof ipcMain.removeHandler==='function')ipcMain.removeHandler('folder-analyzer:select-root');app.removeListener('before-quit',onBeforeQuit);app.removeListener('window-all-closed',onWindowAllClosed);teardownCompleted=true});consume(shutdownPromise,'shutdown');return shutdownPromise}
  function requestQuit(){const promise=shutdown().then(()=>{if(teardownCompleted&&!quitRequested){quitRequested=true;allowFinalQuit=true;app.quit()}},error=>recordError('quit',error));consume(promise,'request-quit');return promise}
  function onBeforeQuit(event){if(allowFinalQuit)return;if(event&&typeof event.preventDefault==='function')event.preventDefault();requestQuit()}
  function onWindowAllClosed(){requestQuit()}
  app.on('before-quit',onBeforeQuit);
  app.on('window-all-closed',onWindowAllClosed);
  return{adapter,registry,sessionStore,ipcController,bindWindow,resolveSelection,shutdown,requestQuit,lifecycleErrors};
}
let bootstrappedRuntime=null;
function bootstrap(electron){
  if(bootstrappedRuntime)return bootstrappedRuntime;
  const {app,BrowserWindow}=electron;
  app.disableHardwareAcceleration();
  const runtime=createMainRuntime(electron);
  bootstrappedRuntime=runtime;
  app.whenReady().then(async()=>{
    if(BrowserWindow.getAllWindows().length)return;
    const win=new electron.BrowserWindow({title:'FolderAnalyzer Build 6',show:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
    const telemetry=process.env.FOLDER_ANALYZER_TEST_TELEMETRY==='1';
    const trace=event=>{if(!telemetry)return;const bounds=win.isDestroyed()?null:win.getBounds();console.log(`FA_BOOTSTRAP ${JSON.stringify({event,count:BrowserWindow.getAllWindows().length,destroyed:win.isDestroyed(),visible:!win.isDestroyed()&&win.isVisible(),minimized:!win.isDestroyed()&&win.isMinimized(),bounds})}`)};
    if(telemetry){win.webContents.on('did-fail-load',(_event,code)=>trace(`did-fail-load:${code}`));win.webContents.on('render-process-gone',(_event,details)=>trace(`render-process-gone:${details.reason}`));win.on('closed',()=>trace('closed'));}
    runtime.bindWindow(win);
    win.once('show',()=>trace('shown'));
    win.once('ready-to-show',()=>{trace('ready-to-show');if(!win.isDestroyed()){win.maximize();win.show()}});
    trace('created');
    await win.loadFile(path.join(__dirname,'..','index.html'));
    trace('loaded');
  }).catch(error=>{runtime.lifecycleErrors.push(Object.freeze({stage:'bootstrap',message:error&&error.message?error.message:String(error)}));try{console.error(`[lifecycle:bootstrap] ${error&&error.message?error.message:String(error)}`)}catch{}runtime.requestQuit()});
  return runtime;
}
function startElectronMain(){return bootstrap(require('electron'))}
if(process.versions&&process.versions.electron&&process.env.FOLDER_ANALYZER_E2E_RUNTIME!=='1')startElectronMain();
module.exports={createMainRuntime,bootstrap,startElectronMain};
