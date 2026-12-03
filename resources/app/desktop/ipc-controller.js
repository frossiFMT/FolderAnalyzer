'use strict';
const {randomUUID,createHash}=require('node:crypto');
const path=require('node:path');
const defaultFs=require('node:fs/promises');
const{scanSelection}=require('./scanner');const{planAlignment}=require('./planner');const{AlignmentCompiler}=require('./plan-compiler');const{RecoveryStore}=require('./recovery-store');
const Core=require('../core.js');
const{planPrivateAnalysis}=require('./authoritative-planner');const{AuthoritativeCompiler}=require('./authoritative-compiler');const{AnalysisSessionStore}=require('./analysis-session-store');
const CHANNELS=Object.freeze({analyze:'folder-analyzer:analyze',align:'folder-analyzer:align',cancel:'folder-analyzer:cancel',progress:'folder-analyzer:progress',result:'folder-analyzer:result',ignoreExtra:'folder-analyzer:ignore-extra',manualAction:'folder-analyzer:manual-action',openFolder:'folder-analyzer:open-folder',previewAlign:'folder-analyzer:preview-align'});
function looksLikeRelativePath(v){return typeof v==='string'&&v.length>0&&v.length<=2000&&!v.includes('\0')&&!/^[A-Za-z]:\\|^\\\\/.test(v);}
const SEGMENT=/^(?!\.{1,2}$)(?!con(?:\.|$)|prn(?:\.|$)|aux(?:\.|$)|nul(?:\.|$)|com[1-9](?:\.|$)|lpt[1-9](?:\.|$))[^\\/:<>"|?*\0]{1,255}$/i;
function coded(code){const e=new Error(code);e.code=code;return e}function exact(v,keys,code='INVALID_REQUEST'){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw coded(code)}
const NATIVE_SEMANTIC_CODES=new Set(['NOT_FOUND','ACCESS_DENIED','DESTINATION_EXISTS','ATOMIC_CAPABILITY_UNAVAILABLE']);
function publicErrorCode(error){if(error&&Object.prototype.hasOwnProperty.call(error,'semanticCode'))return NATIVE_SEMANTIC_CODES.has(error.semanticCode)?error.semanticCode:'OPERATION_FAILED';return error&&typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(error.code)?error.code:'OPERATION_FAILED'}
function identifier(v,code){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{16,96}$/.test(v))throw coded(code);return v}function freeze(v){const c=structuredClone(v),walk=x=>{if(x&&typeof x==='object'){for(const y of Object.values(x))walk(y);Object.freeze(x)}return x};return walk(c)}
function createIpcController({ipcMain,BrowserWindow,adapter,registry,scan=scanSelection,analysisEngine,planner=planAlignment,Compiler=AlignmentCompiler,recoveryStore=(a,t)=>new RecoveryStore(a,t),sessionStore=new AnalysisSessionStore(),authoritativePlanner=planPrivateAnalysis,AuthoritativeCompilerClass=AuthoritativeCompiler,uuid=randomUUID,now,diagnosticLog=()=>{},ignoreStore=null,shell=null,fs=defaultFs}){
 const legacyAnalysis=!analysisEngine;
 const active=new Map(),promises=new Set(),registered=[],closingWindows=new Set();let stopping=false,shutdownPromise=null;
 const ownerOf=e=>{if(!e||!e.sender)throw coded('INVALID_WINDOW');const win=BrowserWindow.fromWebContents(e.sender);if(!win||win.isDestroyed())throw coded('INVALID_WINDOW');return{windowId:String(win.id),senderId:String(e.sender.id),win}};
 const register=(n,h)=>{ipcMain.handle(n,h);registered.push(n)};const send=(owner,channel,value)=>{if(owner.win.isDestroyed())return;try{owner.win.webContents.send(channel,freeze(value))}catch{}};
 const begin=(owner,mode,selectionId,nonce)=>{if(stopping||closingWindows.has(owner.windowId))throw coded('IPC_SHUTTING_DOWN');if(active.has(owner.windowId))throw coded('OPERATION_ALREADY_ACTIVE');const operationId=String(uuid()).slice(0,48);if(!/^[A-Za-z0-9_-]{1,48}$/.test(operationId))throw coded('INVALID_GENERATED_OPERATION_ID');const r={owner,mode,selectionId,nonce,operationId,orchestrator:null,cancelPending:false,promise:null};active.set(owner.windowId,r);return r};
 const assertWindowIdle=windowId=>{const id=String(windowId);if(stopping||closingWindows.has(id))throw coded('IPC_SHUTTING_DOWN');if(active.has(id))throw coded('OPERATION_ALREADY_ACTIVE');return true};
 const progress=(r,p)=>{if(active.get(r.owner.windowId)===r&&!stopping)send(r.owner,CHANNELS.progress,{...p,nonce:r.nonce})};
 const launch=(r,work)=>{const p=Promise.resolve().then(work).then(value=>{if(!stopping)send(r.owner,CHANNELS.result,{nonce:r.nonce,operationId:r.operationId,ok:true,value})},e=>{try{diagnosticLog({ts:new Date().toISOString(),mode:r.mode,operationId:r.operationId,message:e&&e.message,code:e&&e.code,semanticCode:e&&e.semanticCode,operation:e&&e.operation,diagnostics:e&&e.diagnostics,stack:e&&e.stack})}catch{}if(!stopping)send(r.owner,CHANNELS.result,{nonce:r.nonce,operationId:r.operationId,ok:false,error:{code:publicErrorCode(e)}})}).finally(()=>{if(active.get(r.owner.windowId)===r)active.delete(r.owner.windowId);promises.delete(p)});r.promise=p;promises.add(p);return Object.freeze({nonce:r.nonce,operationId:r.operationId,accepted:true})};
 // Best-effort housekeeping: on a FULLY successful alignment (out.status==='completed' --
 // every job completed, none failed or cancelled) the per-run recovery receipts and the
 // audit CSV have done their job and can go, so they don't clutter the real commessa folder.
 // Deliberately conditional: if anything failed or was cancelled, the recovery receipts are
 // exactly what lets a retry resume safely (skip already-completed steps) instead of hitting
 // a false DESTINATION_EXISTS conflict on its own earlier work, so they're kept whenever the
 // run wasn't a clean, complete success. Never lets a cleanup failure affect the result the
 // renderer sees -- it's tidiness, not correctness.
 const cleanupHousekeeping=async(rootPath,out)=>{if(!rootPath||!out||out.status!=='completed')return;try{await fs.rm(path.win32.join(rootPath,'.folder-analyzer-recovery'),{recursive:true,force:true});await fs.rm(path.win32.join(rootPath,'.folder-analyzer-audit.csv'),{force:true})}catch(error){try{diagnosticLog({ts:new Date().toISOString(),mode:'align-cleanup-failed',message:error&&error.message,code:error&&error.code})}catch{}}};
 register(CHANNELS.analyze,async(e,q)=>{const owner=ownerOf(e),started=now?now():Date.now();if(legacyAnalysis){exact(q,['selectionId','nonce']);identifier(q.selectionId,'INVALID_SELECTION');identifier(q.nonce,'INVALID_NONCE');const root=registry.resolveInternal(q.selectionId,owner),r=begin(owner,'analysis',q.selectionId,q.nonce);return launch(r,async()=>{let completed=0,failed=0,status='completed';const entries=[];progress(r,{operationId:r.operationId,mode:'analysis',phase:'analyze',total:null,active:null,current:null,completed,failed,remaining:null,elapsedMs:0,activity:'Scansione',etaMs:null});try{for await(const entry of scan({resolveInternal:()=>root},adapter,q.selectionId,owner,{maxEntries:10000,maxDepth:64,maxBatch:512})){if(r.cancelPending){status='cancelled';break}entries.push(entry);completed++;progress(r,{operationId:r.operationId,mode:'analysis',phase:'analyze',total:null,active:entry.path,current:entry.path,completed,failed,remaining:null,elapsedMs:(now?now():Date.now())-started,activity:'Scansione',etaMs:null})}}catch(err){failed++;status='failed';throw err}finally{progress(r,{operationId:r.operationId,mode:'analysis',phase:'finished',total:completed+failed,active:null,current:null,completed,failed,remaining:0,elapsedMs:(now?now():Date.now())-started,activity:status==='cancelled'?'Analisi annullata':status==='failed'?'Analisi fallita':'Analisi completata',etaMs:null})}return freeze({operationId:r.operationId,selectionId:q.selectionId,status,total:completed+failed,completed,failed,remaining:0,snapshot:{entries}})})}
 exact(q,['templateSelectionId','targetSelectionId','mode','nonce']);identifier(q.templateSelectionId,'INVALID_SELECTION');identifier(q.targetSelectionId,'INVALID_SELECTION');identifier(q.nonce,'INVALID_NONCE');if(!['single','container','auto'].includes(q.mode))throw coded('INVALID_ANALYSIS_MODE');const template=registry.resolveInternal(q.templateSelectionId,{...owner,role:'template'}),target=registry.resolveInternal(q.targetSelectionId,{...owner,role:'target'}),ownerId=createHash('sha256').update(`${owner.windowId}\0${owner.senderId}`).digest('hex').slice(0,32),analysisId=String(uuid()).replaceAll('-','').slice(0,48),context=freeze({template,target,mode:q.mode,owner:{windowId:owner.windowId,senderId:owner.senderId},provenance:{analysisId,ownerId}}),r=begin(owner,'analysis',q.targetSelectionId,q.nonce);return launch(r,async()=>{let report=null,failed=0;const emit=value=>{const elapsedMs=(now?now():Date.now())-started,total=value.total??null,completed=value.completed??0;progress(r,{operationId:r.operationId,mode:'analysis',phase:value.phase,total,active:value.active??null,current:value.active??null,completed,failed:value.failed??0,remaining:value.remaining??(total===null?null:Math.max(0,total-completed)),elapsedMs,activity:value.activity,etaMs:total&&completed?Math.max(0,Math.round(elapsedMs/completed*(total-completed))):null})};try{const outcome=await analysisEngine.analyze(context,{progress:emit,isCancelled:()=>r.cancelPending});report=outcome.publicReport;if(report.status!=='completed'){sessionStore.invalidateOwner(owner);return freeze({...report,canAlign:false,actionCount:0,manualCount:0})}const plan=authoritativePlanner(outcome.privateArtifact),actionCount=plan.jobs.reduce((n,j)=>n+j.intentions.length,0),manualCount=plan.jobs.reduce((n,j)=>n+j.manual.length,0);sessionStore.set(owner,{owner:{windowId:owner.windowId,senderId:owner.senderId},templateSelectionId:q.templateSelectionId,targetSelectionId:q.targetSelectionId,templateGeneration:template.generation,targetGeneration:target.generation,mode:outcome.privateArtifact.provenance.mode,artifact:outcome.privateArtifact,plan});try{diagnosticLog({ts:new Date().toISOString(),mode:'analysis-summary',jobsTotal:report.jobs.length,jobsWithIdentity:outcome.privateArtifact.jobs.length,jobsAlignmentUnavailable:report.jobs.filter(j=>j.alignmentUnavailable).length,actionCount,manualCount,canAlign:actionCount>0,perJob:plan.jobs.map(j=>({displayName:j.displayName,intentions:j.intentions.length,manual:j.manual.length,manualReasons:[...new Set(j.manual.map(m=>m.reason))]}))})}catch{}return freeze({...report,canAlign:actionCount>0,actionCount,manualCount})}catch(error){failed=1;throw error}finally{const completed=report?report.completed:0,total=report?report.total:failed,remaining=report?report.remaining:0,status=report?report.status:'failed';emit({phase:'finished',total,active:null,completed,failed:report?report.failed:failed,remaining,activity:status==='cancelled'?'Analisi annullata':status==='failed'?'Analisi fallita':'Analisi completata'})}})});
 register(CHANNELS.align,async(e,q)=>{const owner=ownerOf(e);if(legacyAnalysis){exact(q,['selectionId','snapshot','nonce']);identifier(q.selectionId,'INVALID_SELECTION');identifier(q.nonce,'INVALID_NONCE');const root=registry.resolveInternal(q.selectionId,owner),plan=planner(freeze(q.snapshot)),r=begin(owner,'alignment',q.selectionId,q.nonce);return launch(r,async()=>{const bindings=new Map();for(const job of plan.jobs){if(r.cancelPending)break;const identities=new Map();for(const step of job.steps)if(!identities.has(step.source))identities.set(step.source,freeze(await adapter.operation('queryIdentity',root.nativeToken,{path:step.source})));bindings.set(job.id,{rootToken:root.nativeToken,auditPath:'.folder-analyzer-audit.csv',identities})}if(bindings.size!==plan.jobs.length)return{mode:'alignment',total:plan.jobs.length,completed:0,failed:0,remaining:plan.jobs.length,status:'cancelled',jobs:[]};const compiler=new Compiler({adapter,recoveryStore,now}),compiled=compiler.compile(plan,bindings,r.operationId);r.orchestrator=compiled.orchestrator;if(r.cancelPending)r.orchestrator.cancel(r.operationId);const out=await compiled.orchestrator.run(compiled.request,p=>progress(r,p));return freeze({mode:out.mode,total:out.total,completed:out.completed,failed:out.failed,remaining:out.remaining,status:out.status,jobs:out.jobs.map(j=>j.ok?{name:j.name,ok:true}:{name:j.name,ok:false,code:j.code})})})}
 exact(q,['nonce','mode','jobId']);identifier(q.nonce,'INVALID_NONCE');if(q.mode==='all'){if(Object.keys(q).length!==2)throw coded('INVALID_REQUEST')}else if(q.mode==='selected'){if(Object.keys(q).length!==3||typeof q.jobId!=='string'||!/^j-[a-f0-9]{24}$/.test(q.jobId))throw coded('INVALID_REQUEST')}else throw coded('INVALID_REQUEST');const session=sessionStore.get(owner),selectedJobs=q.mode==='all'?session.plan.jobs:session.plan.jobs.filter(job=>job.jobId===q.jobId);if(selectedJobs.length!==(q.mode==='all'?session.plan.jobs.length:1))throw coded('STALE_JOB_SELECTION');const template=registry.resolveInternal(session.templateSelectionId,{...owner,role:'template'}),target=registry.resolveInternal(session.targetSelectionId,{...owner,role:'target'});if(template.generation!==session.templateGeneration||target.generation!==session.targetGeneration){sessionStore.invalidateOwner(owner);throw coded('STALE_ANALYSIS_SESSION')}const selectedPlan=freeze({version:session.plan.version,provenance:session.plan.provenance,jobs:selectedJobs});const r=begin(owner,'alignment',session.targetSelectionId,q.nonce);return launch(r,async()=>{const compiler=new AuthoritativeCompilerClass({adapter,resolveTarget:async(id,ownerId)=>{if(ownerId!==session.plan.provenance.ownerId)throw coded('SELECTION_OWNER_MISMATCH');return registry.resolveInternal(id,{...owner,role:'target'})},probeCapability:token=>adapter.probeRootToken(token)}),jobs=selectedPlan.jobs.map(job=>({jobId:job.jobId,operationId:`analysis-${createHash('sha256').update(JSON.stringify(job)).digest('hex').slice(0,32)}`,relativeRoot:session.mode==='container'?job.displayName:''})),compiled=await compiler.compilePrivatePlan(selectedPlan,{targetSelectionId:session.targetSelectionId,auditPath:'.folder-analyzer-audit.csv',jobs});const out=await compiled.run({isCancelled:()=>r.cancelPending,progress:value=>progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',...value})});try{diagnosticLog({ts:new Date().toISOString(),mode:'alignment-summary',out})}catch{}await cleanupHousekeeping(target.rootPath,out);return freeze({...out,mode:'alignment'})})});

 // Read-only preview of what CHANNELS.align would do for the same {mode,jobId} request --
 // the plan was already computed at analyze time (authoritativePlanner, above) and sits in
 // session.plan, so this just reads it back in a redacted shape (action + relative
 // source/target only -- no preconditionId, no NTFS evidence/identity) for the renderer to
 // show the user before they confirm. No begin()/launch() choreography: nothing is mutated,
 // same as ignoreExtra/openFolder. 'remove-empty-source-conditional' intentions are omitted
 // from the list: they're always the automatic cleanup half of the *previous*
 // merge-directory-conditional entry for the same source, not a distinct user-facing action.
 register(CHANNELS.previewAlign,async(e,q)=>{
  const owner=ownerOf(e);
  exact(q,['nonce','mode','jobId']);
  identifier(q.nonce,'INVALID_NONCE');
  if(q.mode==='all'){if(Object.keys(q).length!==2)throw coded('INVALID_REQUEST')}
  else if(q.mode==='selected'){if(Object.keys(q).length!==3||typeof q.jobId!=='string'||!/^j-[a-f0-9]{24}$/.test(q.jobId))throw coded('INVALID_REQUEST')}
  else throw coded('INVALID_REQUEST');
  const session=sessionStore.get(owner);
  const selectedJobs=q.mode==='all'?session.plan.jobs:session.plan.jobs.filter(job=>job.jobId===q.jobId);
  if(selectedJobs.length!==(q.mode==='all'?session.plan.jobs.length:1))throw coded('STALE_JOB_SELECTION');
  const template=registry.resolveInternal(session.templateSelectionId,{...owner,role:'template'}),target=registry.resolveInternal(session.targetSelectionId,{...owner,role:'target'});
  if(template.generation!==session.templateGeneration||target.generation!==session.targetGeneration){sessionStore.invalidateOwner(owner);throw coded('STALE_ANALYSIS_SESSION')}
  const jobs=selectedJobs.map(job=>({
   jobId:job.jobId,
   displayName:job.displayName,
   actions:job.intentions.filter(i=>i.action!=='remove-empty-source-conditional').map(i=>({action:i.action,target:i.target||null,source:i.source||null})),
   manualCount:job.manual.length
  }));
  return freeze({jobs});
 });

 // Per-job whitelist of "extra" folders the user has told the app to stop flagging.
 // Pure bookkeeping (a JSON file), no filesystem mutation, so no begin()/launch() choreography:
 // it behaves like the direct 'folder-analyzer:select-root' handler in main.js.
 register(CHANNELS.ignoreExtra,async(e,q)=>{
  ownerOf(e);
  if(!q||typeof q!=='object'||Array.isArray(q))throw coded('INVALID_REQUEST');
  identifier(q.nonce,'INVALID_NONCE');
  if(!/^j-[a-f0-9]{24}$/.test(q.jobId||''))throw coded('INVALID_REQUEST');
  if(!ignoreStore)throw coded('IGNORE_STORE_UNAVAILABLE');
  await ignoreStore.load();
  const kind=q.kind===undefined?'extra':q.kind;
  if(!['extra','content-warning','missing','rename'].includes(kind))throw coded('INVALID_REQUEST');
  const extraKeys=q.kind===undefined?0:1;
  if(q.action==='list'){
   if(Object.keys(q).length!==3+extraKeys)throw coded('INVALID_REQUEST');
   return freeze({items:ignoreStore.list(q.jobId)});
  }
  if(q.action==='add'){
   if(Object.keys(q).length!==5+extraKeys)throw coded('INVALID_REQUEST');
   if(typeof q.jobDisplayName!=='string'||!q.jobDisplayName||q.jobDisplayName.length>160||/[\0\r\n]/.test(q.jobDisplayName))throw coded('INVALID_REQUEST');
   if(!looksLikeRelativePath(q.relative))throw coded('INVALID_REQUEST');
   return freeze({items:await ignoreStore.add(q.jobId,q.jobDisplayName,q.relative,kind)});
  }
  if(q.action==='remove'){
   if(Object.keys(q).length!==4+extraKeys)throw coded('INVALID_REQUEST');
   if(!looksLikeRelativePath(q.relative))throw coded('INVALID_REQUEST');
   return freeze({items:await ignoreStore.remove(q.jobId,q.relative,kind)});
  }
  throw coded('INVALID_REQUEST');
 });

 // "Sposta file" ('move-files': the files sitting directly in an extra folder -- core.js's
 // entry.containedFiles -- moved into a conforming folder of the same job; the user picks the
 // destination, the file list is re-derived here from the analysis, a name already present in
 // the destination is skipped and reported, never overwritten), "Sposta in _Da eliminare" (soft-delete: the
 // native helper can only remove EMPTY directories, so a real recursive delete isn't a safe
 // primitive here -- moving the whole subtree into a holding folder uses only the same
 // already-audited moveNoReplace primitive the rest of the app relies on, and leaves the
 // final, irreversible deletion to the user in Explorer, where the Recycle Bin protects them),
 // "Rinomina cartella" (a machine folder recognized only via core.js's no-hyphen fallback --
 // role 'subjob-manual-rename' -- to its canonical hyphenated name; never automatic on
 // Allinea, see authoritative-planner.js, but now a single confirmed click here instead of a
 // manual rename in Explorer), and "Rinomina file" (an individual PLC/Schema file that fails
 // the content rule -- see core.js's validateRequiredFiles -- to a name the user supplies,
 // typically starting from the app's own suggestion). All four are real filesystem mutation,
 // so they go through begin()/launch() and AuthoritativeCompiler exactly like the modern
 // CHANNELS.align handler above -- same progress panel, same recovery receipts, same audit
 // trail.
 register(CHANNELS.manualAction,async(e,q)=>{
  const owner=ownerOf(e);
  exact(q,['nonce','jobId','manualAction','extraRelative','missingRelative','folderRelative','oldName','targetName']);
  identifier(q.nonce,'INVALID_NONCE');
  if(!/^j-[a-f0-9]{24}$/.test(q.jobId))throw coded('INVALID_REQUEST');
  if(!['move-files','trash','delete','rename-folder','rename-entry','rename-file'].includes(q.manualAction))throw coded('INVALID_REQUEST');

  const isExtraAction=q.manualAction==='move-files'||q.manualAction==='trash'||q.manualAction==='delete';
  if(isExtraAction){
   if(!looksLikeRelativePath(q.extraRelative))throw coded('INVALID_REQUEST');
   if(q.missingRelative!==null&&q.missingRelative!==undefined)throw coded('INVALID_REQUEST');
   // 'move-files' carries its destination folder in folderRelative; the other extra actions none.
   if(q.manualAction==='move-files'){if(!looksLikeRelativePath(q.folderRelative)||q.folderRelative.split('\\').some(part=>!SEGMENT.test(part)))throw coded('INVALID_REQUEST');}
   else if(q.folderRelative!=null)throw coded('INVALID_REQUEST');
   if(q.oldName!=null||q.targetName!=null)throw coded('INVALID_REQUEST');
  }else{
   if(q.extraRelative!=null||q.missingRelative!=null)throw coded('INVALID_REQUEST');
   // 'rename-entry' accepts '' = the job root itself (only meaningful in container mode).
   const rootRename=q.manualAction==='rename-entry'&&q.folderRelative==='';
   if(!rootRename&&(!looksLikeRelativePath(q.folderRelative)||q.folderRelative.split('\\').some(part=>!SEGMENT.test(part))))throw coded('INVALID_REQUEST');
   if(q.manualAction==='rename-folder'||q.manualAction==='rename-entry'){
    // The new folder name is never taken from the client: it is re-derived server-side, below,
    // from the same analysis-time entry core.js already computed it from (entry.renameTo) --
    // there is exactly one correct canonical name, so there is nothing for the user to type.
    if(q.oldName!=null||q.targetName!=null)throw coded('INVALID_REQUEST');
   }else{
    if(!SEGMENT.test(q.oldName||''))throw coded('INVALID_REQUEST');
    if(!SEGMENT.test(q.targetName||''))throw coded('INVALID_REQUEST');
    if(q.targetName===q.oldName)throw coded('INVALID_REQUEST');
   }
  }

  const session=sessionStore.get(owner);
  const job=session.artifact.jobs.find(j=>j.jobId===q.jobId);
  if(!job)throw coded('STALE_JOB_SELECTION');

  let extraEntry=null,renameSource=null,renameTarget=null,filesToMove=null,foldersToMove=[];
  if(isExtraAction){
   extraEntry=job.comparison.entries.find(en=>en.status==='extra'&&(en.actualPathSegments||[]).join('\\')===q.extraRelative);
   if(!extraEntry)throw coded('STALE_ANALYSIS_SESSION');
   if(q.manualAction==='move-files'){
    // What moves is exactly what the analysis saw directly inside this extra folder (never a
    // client-supplied list): its direct files, plus its direct subfolders as whole units (see
    // below, foldersToMove). The destination must be a folder the analysis found conforming
    // ('match') in the same job -- so content can only land in a real, correct template folder.
    filesToMove=Array.isArray(extraEntry.containedFiles)?extraEntry.containedFiles.filter(name=>typeof name==='string'&&SEGMENT.test(name)):[];
    const destinationEntry=job.comparison.entries.find(en=>en.status==='match'&&(en.actualPathSegments||[]).join('\\')===q.folderRelative);
    if(!destinationEntry)throw coded('STALE_ANALYSIS_SESSION');
   }
  }else if(q.manualAction==='rename-folder'){
   const folderEntry=job.comparison.entries.find(en=>en.status==='rename-suggested'&&en.role==='subjob-manual-rename'&&(en.actualPathSegments||[]).join('\\')===q.folderRelative);
   if(!folderEntry||typeof folderEntry.renameTo!=='string'||!folderEntry.renameTo)throw coded('STALE_ANALYSIS_SESSION');
   renameSource=q.folderRelative;
   renameTarget=folderEntry.actualPathSegments.slice(0,-1).concat(folderEntry.renameTo).join('\\');
  }else if(q.manualAction==='rename-entry'){
   // "Rinomina" on any rename-suggested row of the main table. As for 'rename-folder', the new
   // name is never taken from the client: it is the analysis-time expected name.
   const folderEntry=job.comparison.entries.find(en=>en.status==='rename-suggested'&&(en.actualPathSegments||[]).join('\\')===q.folderRelative);
   if(!folderEntry)throw coded('STALE_ANALYSIS_SESSION');
   const newName=typeof folderEntry.renameTo==='string'&&folderEntry.renameTo?folderEntry.renameTo:folderEntry.expectedName;
   if(typeof newName!=='string'||!SEGMENT.test(newName))throw coded('STALE_ANALYSIS_SESSION');
   if(q.folderRelative===''){
    // In 'single' mode the job folder IS the selected target root: it is renamed below by
    // releasing the selection, renaming the folder and registering it again under the new name.
    if(session.mode!=='container'&&(typeof registry.detach!=='function'||typeof adapter.probeRoot!=='function'))throw coded('ROOT_RENAME_REQUIRES_CONTAINER');
    renameSource=job.displayName;renameTarget=newName;
   }else{
    renameSource=q.folderRelative;
    renameTarget=folderEntry.actualPathSegments.slice(0,-1).concat(newName).join('\\');
   }
   if(renameSource===renameTarget)throw coded('STALE_ANALYSIS_SESSION');
  }else{
   const folderEntry=job.comparison.entries.find(en=>en.status==='content-warning'&&Array.isArray(en.files)&&(en.actualPathSegments||[]).join('\\')===q.folderRelative&&en.files.some(f=>f&&f.name===q.oldName));
   if(!folderEntry)throw coded('STALE_ANALYSIS_SESSION');
   // A file in "10. Plc" may only be renamed to a name that satisfies the PLC rule itself
   // (core.js's isValidPlcFilename: starts with the job code and contains a YYYY-MM-DD date),
   // otherwise the rename would leave the folder exactly as non-conforming as before. The job
   // code is re-derived here from the analysis-time job name, never taken from the client.
   if(folderEntry.contentRule==='plc-file'){
    const parsedRoot=Core.parseJobRootName(job.displayName);
    if(!parsedRoot||!Core.isValidPlcFilename(q.targetName,parsedRoot.code))throw coded('INVALID_PLC_FILENAME');
   }
   // Same reasoning for "50. Schema": the new name must carry one of the accepted extensions
   // (core.js's isValidSchemaFilename: .pdf, .sch, .sh).
   if(folderEntry.contentRule==='schema-file'&&!Core.isValidSchemaFilename(q.targetName))throw coded('INVALID_SCHEMA_FILENAME');
   renameSource=`${q.folderRelative}\\${q.oldName}`;
   renameTarget=`${q.folderRelative}\\${q.targetName}`;
  }

  const template=registry.resolveInternal(session.templateSelectionId,{...owner,role:'template'}),target=registry.resolveInternal(session.targetSelectionId,{...owner,role:'target'});
  if(template.generation!==session.templateGeneration||target.generation!==session.targetGeneration){sessionStore.invalidateOwner(owner);throw coded('STALE_ANALYSIS_SESSION')}

  // Walk the identity tree captured at analysis time (job.targetTree) to read a folder's
  // current NTFS identity (the extra folder for trash/delete/move-files, the machine folder
  // itself for rename-folder). Individual files are never part of
  // this tree (only directories get a queryIdentity call during analysis -- see
  // RealAnalysisEngine#identityTree), so 'rename-file' queries its source file's identity
  // live, right before compiling the plan below, instead of walking this tree.
  const walk=(segments)=>{let node=job.targetTree;for(const part of segments){node=node&&node.children&&node.children[part];if(!node)return null}return node};
  let extraNode=null,renameFolderNode=null;
  if(isExtraAction){
   extraNode=walk(q.extraRelative.split('\\'));
   if(!extraNode)throw coded('STALE_ANALYSIS_SESSION');
   if(q.manualAction==='move-files'){
    // Rule: stop one level below the extra folder. Direct files move one by one, direct
    // subfolders move as whole units (with everything inside them); nothing deeper is
    // looked at individually. Their identities come from the analysis-time tree.
    // Only subfolders that are themselves 'extra' entries of this analysis (same list the user
    // sees: an ignored subfolder is not there and is not moved).
    const depth=q.extraRelative.split('\\').length;
    foldersToMove=job.comparison.entries.filter(en=>en.status==='extra'&&Array.isArray(en.actualPathSegments)&&en.actualPathSegments.length===depth+1&&en.actualPathSegments.slice(0,depth).join('\\')===q.extraRelative).map(en=>en.actualPathSegments[depth]).filter(name=>SEGMENT.test(name)&&extraNode.children&&extraNode.children[name]&&extraNode.children[name].identity).sort((a,b)=>a.localeCompare(b));
    if(!filesToMove.length&&!foldersToMove.length)throw coded('NO_FILES_TO_MOVE');
   }
  }else if(q.manualAction==='rename-folder'||(q.manualAction==='rename-entry'&&q.folderRelative!=='')){
   renameFolderNode=walk(renameSource.split('\\'));
   if(!renameFolderNode)throw coded('STALE_ANALYSIS_SESSION');
  }else if(q.manualAction==='rename-entry'){
   renameFolderNode=job.targetTree;
   if(!renameFolderNode||!renameFolderNode.identity)throw coded('STALE_ANALYSIS_SESSION');
  }
  const relativeRoot=session.mode==='container'?job.displayName:'';
  const stableId=parts=>createHash('sha256').update(parts.join('\0')).digest('hex').slice(0,32);
  const opSeed=`manual-${q.manualAction}-${q.jobId}-${q.extraRelative||''}-${q.missingRelative||''}-${q.folderRelative||''}-${q.oldName||''}-${q.targetName||''}-${q.nonce}`;
  const operationId=`manual-${createHash('sha256').update(opSeed).digest('hex').slice(0,32)}`;

  const r=begin(owner,'alignment',session.targetSelectionId,q.nonce);
  return launch(r,async()=>{
   if(q.manualAction==='delete'){
    // "Elimina selezionati": permanent delete (no "_Da eliminare", no Recycle Bin), requested
    // explicitly by the user and confirmed in the renderer. The native helper has no recursive
    // delete primitive, so this runs in Node -- but only after the same safety checks the rest
    // of the app relies on: the folder must still have the NTFS identity it had at analysis
    // time (nothing swapped in since), the resolved path must stay inside the target root,
    // and it must not be a link/junction.
    const relativeInRoot=relativeRoot?`${relativeRoot}\\${q.extraRelative}`:q.extraRelative;
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:q.extraRelative,completed:0,failed:0,conflicts:0,remaining:1,activity:`Eliminazione di ${q.extraRelative}`});
    const live=await adapter.operation('queryIdentity',target.nativeToken,{path:relativeInRoot});
    if(!live||live.identity!==extraNode.identity)throw coded('SOURCE_IDENTITY_MISMATCH');
    const base=path.win32.resolve(target.rootPath).replace(/\\+$/,'');
    const absolute=path.win32.resolve(base,relativeInRoot);
    if(!absolute.toLocaleLowerCase('en-US').startsWith(base.toLocaleLowerCase('en-US')+'\\')||absolute.length<=base.length+1)throw coded('INVALID_REQUEST');
    const stat=await fs.lstat(absolute);
    if(stat.isSymbolicLink())throw coded('REPARSE_POINT_REJECTED');
    await fs.rm(absolute,{recursive:true,force:false,maxRetries:3,retryDelay:200});
    try{diagnosticLog({ts:new Date().toISOString(),mode:'manual-action-summary',manualAction:'delete',jobId:q.jobId,extraRelative:q.extraRelative,deleted:true})}catch{}
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:null,completed:1,failed:0,conflicts:0,remaining:0,activity:'Eliminazione completata'});
    return freeze({total:1,completed:1,failed:0,conflicts:0,remaining:0,status:'completed',active:null,current:null,jobs:[{name:job.displayName,ok:true,manual:[],conflicts:0}],mode:'alignment'});
   }
   if(q.manualAction==='rename-entry'&&q.folderRelative===''&&session.mode!=='container'){
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:renameSource,completed:0,failed:0,conflicts:0,remaining:1,activity:`Rinomina di ${renameSource}`});
    const live=await adapter.operation('queryIdentity',target.nativeToken,{});
    if(!live||live.identity!==job.targetTree.identity)throw coded('SOURCE_IDENTITY_MISMATCH');
    const oldPath=path.win32.resolve(target.rootPath).replace(/\\+$/,'');
    const parent=path.win32.dirname(oldPath);
    if(!parent||parent===oldPath)throw coded('INVALID_REQUEST');
    const sourceName=path.win32.basename(oldPath);
    const newPath=path.win32.join(parent,renameTarget);
    if(sourceName===renameTarget)throw coded('STALE_ANALYSIS_SESSION');
    const caseOnly=sourceName.toLocaleLowerCase('en-US')===renameTarget.toLocaleLowerCase('en-US');
    const exists=async p=>{try{await fs.lstat(p);return true}catch(error){if(error&&error.code==='ENOENT')return false;throw error}};
    if(!caseOnly&&await exists(newPath))throw coded('DESTINATION_EXISTS');
    if((await fs.lstat(oldPath)).isSymbolicLink())throw coded('REPARSE_POINT_REJECTED');
    await registry.detach(session.targetSelectionId,{...owner,role:'target'});
    let finalPath=oldPath,renameError=null;
    try{
     // Single step even for a case-only change (Windows renames the same folder in place):
     // never an intermediate name, which server-side anti-ransomware filters can flag.
     await fs.rename(oldPath,newPath);
     finalPath=newPath;
    }catch(error){renameError=error}
    let selection=null;
    try{const nativeToken=await adapter.probeRoot(finalPath);selection=await registry.register({rootPath:finalPath,nativeToken,role:'target',windowId:owner.windowId,senderId:owner.senderId})}catch{}
    const failCode=renameError?publicErrorCode(renameError):null;
    try{diagnosticLog({ts:new Date().toISOString(),mode:'manual-action-summary',manualAction:'rename-root-single',jobId:q.jobId,from:renameSource,to:renameTarget,ok:!renameError,code:failCode,message:renameError&&renameError.message||null,reselected:!!selection})}catch{}
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:null,completed:renameError?0:1,failed:renameError?1:0,conflicts:0,remaining:0,activity:renameError?'Rinomina non riuscita':'Rinomina completata'});
    return freeze({total:1,completed:renameError?0:1,failed:renameError?1:0,conflicts:0,remaining:0,status:renameError?'failed':'completed',active:null,current:null,jobs:[{name:renameTarget,ok:!renameError,code:failCode,manual:[],conflicts:0}],mode:'alignment',newSelection:selection?{selectionId:selection.selectionId,displayName:selection.displayName,role:'target'}:null});
   }
   if(q.manualAction==='rename-entry'&&renameSource.split('\\').pop().toLocaleLowerCase('en-US')===renameTarget.split('\\').pop().toLocaleLowerCase('en-US')){
    const isRoot=q.folderRelative==='';
    const relFrom=isRoot?renameSource:(relativeRoot?`${relativeRoot}\\${renameSource}`:renameSource);
    const relTo=isRoot?renameTarget:(relativeRoot?`${relativeRoot}\\${renameTarget}`:renameTarget);
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:renameSource,completed:0,failed:0,conflicts:0,remaining:1,activity:`Rinomina di ${renameSource}`});
    const live=await adapter.operation('queryIdentity',target.nativeToken,{path:relFrom});
    if(!live||live.identity!==renameFolderNode.identity)throw coded('SOURCE_IDENTITY_MISMATCH');
    const base=path.win32.resolve(target.rootPath).replace(/\\+$/,'');
    const from=path.win32.resolve(base,relFrom),to=path.win32.resolve(base,relTo);
    const inside=p=>p.toLocaleLowerCase('en-US').startsWith(base.toLocaleLowerCase('en-US')+'\\');
    if(!inside(from)||!inside(to)||path.win32.dirname(from)!==path.win32.dirname(to))throw coded('INVALID_REQUEST');
    if((await fs.lstat(from)).isSymbolicLink())throw coded('REPARSE_POINT_REJECTED');
    await fs.rename(from,to);
    try{diagnosticLog({ts:new Date().toISOString(),mode:'manual-action-summary',manualAction:'rename-case-only',jobId:q.jobId,from:renameSource,to:renameTarget})}catch{}
    progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:1,active:null,completed:1,failed:0,conflicts:0,remaining:0,activity:'Rinomina completata'});
    return freeze({total:1,completed:1,failed:0,conflicts:0,remaining:0,status:'completed',active:null,current:null,jobs:[{name:job.displayName,ok:true,manual:[],conflicts:0}],mode:'alignment'});
   }
   const compiler=new AuthoritativeCompilerClass({adapter,resolveTarget:async(id,ownerId)=>{if(ownerId!==session.plan.provenance.ownerId)throw coded('SELECTION_OWNER_MISMATCH');return registry.resolveInternal(id,{...owner,role:'target'})},probeCapability:token=>adapter.probeRootToken(token)});
   const at=value=>relativeRoot?`${relativeRoot}\\${value}`:value;
   const intentions=[];
   let skippedFiles=[];const movedFolderNames=[];
   if(q.manualAction==='move-files'){
    // One no-replace move per file (the native moveNoReplace works on files as well and keeps
    // the file's NTFS identity). A name that already exists in the destination is checked live
    // and skipped -- reported back to the user -- instead of failing the whole operation; the
    // native primitive would refuse to overwrite it anyway (DESTINATION_EXISTS). A file that
    // disappeared since the analysis is skipped the same way. The extra folder itself is left
    // in place, even when it ends up empty: the user removes it with "Elimina selezionati".
    for(const name of filesToMove){
     const source=`${q.extraRelative}\\${name}`,destination=`${q.folderRelative}\\${name}`;
     if(!(await compiler.absent(target.nativeToken,at(destination)))){skippedFiles.push({name,reason:'exists'});continue}
     let live;
     try{live=await compiler.identity(target.nativeToken,at(source))}catch(error){if(error&&(error.semanticCode||error.code)==='NOT_FOUND'){skippedFiles.push({name,reason:'missing'});continue}throw error}
     intentions.push({action:'move-directory-no-replace',source,target:destination,preconditionId:stableId([q.jobId,'manual-move-file',source,destination,q.nonce]),evidence:{sourceIdentity:live.identity,destinationExpected:'absent',comparisonVersion:1}});
    }
    // Direct subfolders: one no-replace move each, the whole subtree travels with it. The
    // identity is the analysis-time one, re-verified live by the compiler before moving. A
    // folder with the same name already in the destination is skipped (never merged).
    for(const name of foldersToMove){
     const source=`${q.extraRelative}\\${name}`,destination=`${q.folderRelative}\\${name}`;
     if(!(await compiler.absent(target.nativeToken,at(destination)))){skippedFiles.push({name,reason:'exists',kind:'folder'});continue}
     intentions.push({action:'move-directory-no-replace',source,target:destination,preconditionId:stableId([q.jobId,'manual-move-subfolder',source,destination,q.nonce]),evidence:{sourceIdentity:extraNode.children[name].identity,destinationExpected:'absent',comparisonVersion:1}});
     movedFolderNames.push(name);
    }
    if(!intentions.length){
     try{diagnosticLog({ts:new Date().toISOString(),mode:'manual-action-summary',manualAction:'move-files',jobId:q.jobId,extraRelative:q.extraRelative,folderRelative:q.folderRelative,moved:0,skipped:skippedFiles})}catch{}
     progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',total:0,active:null,completed:0,failed:0,conflicts:0,remaining:0,activity:'Nessun elemento spostato'});
     return freeze({total:1,completed:1,failed:0,conflicts:0,remaining:0,status:'completed',active:null,current:null,jobs:[{name:job.displayName,ok:true,manual:[],conflicts:0}],mode:'alignment',movedFiles:0,movedFolders:0,skippedFiles});
    }
   }else if(q.manualAction==='trash'){
    const HOLDING='_Da eliminare';
    const destination=`${HOLDING}\\${q.extraRelative}`;
    const destSegments=destination.split('\\');
    const ancestors=destSegments.slice(0,-1).map((_,i)=>destSegments.slice(0,i+1).join('\\'));
    // Checked live (not from the analysis-time snapshot): an earlier "trash" action in this
    // same session may already have created some ancestors (e.g. "_Da eliminare" itself)
    // without the user re-running analysis in between.
    for(const ancestor of ancestors){
     if(await compiler.absent(target.nativeToken,at(ancestor))){
      intentions.push({action:'create-directory',target:ancestor,preconditionId:stableId([q.jobId,'manual-mkdir',ancestor]),evidence:{expected:'absent',comparisonVersion:1}});
     }
    }
    intentions.push({action:'move-directory-no-replace',source:q.extraRelative,target:destination,preconditionId:stableId([q.jobId,'manual-trash',q.extraRelative]),evidence:{sourceIdentity:extraNode.identity,destinationExpected:'absent',comparisonVersion:1}});
   }else if(q.manualAction==='rename-entry'){
    const isRoot=q.folderRelative==='';
    const action=isRoot?'move-job-root-no-replace':'move-directory-no-replace';
    const identity=renameFolderNode.identity;
    const fromName=renameSource.split('\\').pop(),toName=renameTarget.split('\\').pop();
    const caseOnly=fromName.toLocaleLowerCase('en-US')===toName.toLocaleLowerCase('en-US');
    // A different folder already using the target name: "Allinea" merges the two, a plain
    // rename must not -- report the collision instead.
    if(!caseOnly&&(isRoot?!(await compiler.absent(target.nativeToken,renameTarget)):!!walk(renameTarget.split('\\'))))throw coded('DESTINATION_EXISTS');
    {
     intentions.push({action,source:renameSource,target:renameTarget,preconditionId:stableId([q.jobId,'manual-rename-entry',renameSource,renameTarget,q.nonce]),evidence:{sourceIdentity:identity,destinationExpected:'absent',comparisonVersion:1}});
    }
   }else if(q.manualAction==='rename-folder'){
    intentions.push({action:'move-directory-no-replace',source:renameSource,target:renameTarget,preconditionId:stableId([q.jobId,'manual-rename-folder',renameSource,renameTarget]),evidence:{sourceIdentity:renameFolderNode.identity,destinationExpected:'absent',comparisonVersion:1}});
   }else{
    const liveIdentity=await compiler.identity(target.nativeToken,at(renameSource));
    intentions.push({action:'move-directory-no-replace',source:renameSource,target:renameTarget,preconditionId:stableId([q.jobId,'manual-rename-file',renameSource,renameTarget,q.nonce]),evidence:{sourceIdentity:liveIdentity.identity,destinationExpected:'absent',comparisonVersion:1}});
   }
   const plan=freeze({version:1,provenance:session.plan.provenance,jobs:[{jobId:q.jobId,displayName:job.displayName,intentions,manual:[],noChanges:false}]});
   const compiled=await compiler.compilePrivatePlan(plan,{targetSelectionId:session.targetSelectionId,auditPath:'.folder-analyzer-audit.csv',jobs:[{jobId:q.jobId,operationId,relativeRoot}]});
   const out=await compiled.run({isCancelled:()=>r.cancelPending,progress:value=>progress(r,{operationId:r.operationId,mode:'alignment',phase:'align',...value})});
   try{diagnosticLog({ts:new Date().toISOString(),mode:'manual-action-summary',manualAction:q.manualAction,jobId:q.jobId,extraRelative:q.extraRelative||null,missingRelative:q.missingRelative||null,folderRelative:q.folderRelative||null,oldName:q.oldName||null,targetName:q.targetName||null,out})}catch{}
   await cleanupHousekeeping(target.rootPath,out);
   if(q.manualAction==='move-files')return freeze({...out,mode:'alignment',movedFiles:out.status==='completed'?intentions.length-movedFolderNames.length:0,movedFolders:out.status==='completed'?movedFolderNames.length:0,movedFolderNames:out.status==='completed'?movedFolderNames.slice():[],skippedFiles});
   return freeze({...out,mode:'alignment'});
  });
 });

 // "Apri cartella" -- reveals a table row's folder directly in Esplora risorse. Read-only
 // OS action (no filesystem mutation, no native helper involved), so no begin()/launch()
 // choreography, like the ignoreExtra handler above. Only rows whose folder actually exists
 // on the target (entry.actualPathSegments is set -- a 'missing' entry has none, since
 // nothing has been created there yet) can be opened. The absolute path is resolved here,
 // server-side, from the session's own root-registry entry (registry.resolveInternal, same
 // as every other handler) and is only ever handed to shell.openPath -- it never crosses
 // back into the renderer, keeping the publicSafe() no-absolute-path guarantee intact.
 register(CHANNELS.openFolder,async(e,q)=>{
  const owner=ownerOf(e);
  exact(q,['nonce','jobId','relative']);
  identifier(q.nonce,'INVALID_NONCE');
  if(!/^j-[a-f0-9]{24}$/.test(q.jobId))throw coded('INVALID_REQUEST');
  if(typeof q.relative!=='string'||q.relative.length>2000||q.relative.includes('\0'))throw coded('INVALID_REQUEST');
  if(q.relative!==''&&(!looksLikeRelativePath(q.relative)||q.relative.split('\\').some(part=>!SEGMENT.test(part))))throw coded('INVALID_REQUEST');
  if(!shell)throw coded('OPEN_FOLDER_UNAVAILABLE');

  const session=sessionStore.get(owner);
  const job=session.artifact.jobs.find(j=>j.jobId===q.jobId);
  if(!job)throw coded('STALE_JOB_SELECTION');
  const entry=job.comparison.entries.find(en=>Array.isArray(en.actualPathSegments)&&en.actualPathSegments.join('\\')===q.relative);
  if(!entry)throw coded('STALE_ANALYSIS_SESSION');

  const target=registry.resolveInternal(session.targetSelectionId,{...owner,role:'target'});
  if(target.generation!==session.targetGeneration){sessionStore.invalidateOwner(owner);throw coded('STALE_ANALYSIS_SESSION')}
  const relativeRoot=session.mode==='container'?job.displayName:'';
  // path.win32 explicitly (not the bare path module): this app is Windows-only end to end
  // (native helper, SEGMENT rules, backslash-joined relative strings throughout), and the
  // plain path module follows whatever OS Node happens to run on, which would silently mix
  // separators if this code ever ran or were tested on a non-Windows host.
  const absolute=q.relative?path.win32.join(target.rootPath,relativeRoot,q.relative):path.win32.join(target.rootPath,relativeRoot);
  const failure=await shell.openPath(absolute);
  if(failure)throw coded('OPEN_FOLDER_FAILED');
  return freeze({opened:true});
 });

 register(CHANNELS.cancel,async(e,q)=>{exact(q,['operationId','nonce']);identifier(q.nonce,'INVALID_NONCE');if(typeof q.operationId!=='string')throw coded('INVALID_OPERATION_ID');const owner=ownerOf(e),r=active.get(owner.windowId);if(!r||r.operationId!==q.operationId||r.nonce!==q.nonce)throw coded('OPERATION_OWNER_MISMATCH');r.cancelPending=true;if(r.orchestrator)r.orchestrator.cancel(r.operationId);return Object.freeze({nonce:r.nonce,operationId:r.operationId,accepted:true})});
 const drain=windowId=>{const id=windowId===undefined?undefined:String(windowId);if(id===undefined)stopping=true;else closingWindows.add(id);const targets=[...active.values()].filter(r=>id===undefined||r.owner.windowId===id);for(const r of targets){r.cancelPending=true;if(r.orchestrator)r.orchestrator.cancel(r.operationId)}return Promise.allSettled(targets.map(r=>r.promise).filter(Boolean))};
 return Object.freeze({CHANNELS,active,sessionStore,assertWindowIdle,drainWindow:id=>drain(id),shutdown(){return shutdownPromise||(shutdownPromise=drain())},dispose(){stopping=true;if(typeof ipcMain.removeHandler==='function')for(const n of registered)ipcMain.removeHandler(n);registered.length=0}})
}
module.exports={createIpcController,CHANNELS};
