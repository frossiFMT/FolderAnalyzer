'use strict';
const PROGRESS='folder-analyzer:progress',RESULT='folder-analyzer:result';
function createPreloadApi(ipcRenderer,nonceFactory=()=>globalThis.crypto.randomUUID().replaceAll('-','')){
 const operations=new Map();
 const settleResult=message=>{const op=message&&operations.get(message.nonce);if(!op||op.done)return;if(!op.ack){op.pendingResult=structuredClone(message);return}if(message.operationId!==op.operationId)return;op.done=true;operations.delete(message.nonce);if(message.ok){const safe=structuredClone(message.value);if(safe&&typeof safe==='object')delete safe.operationId;op.resolve(safe)}else op.reject(Object.assign(Error(message.error.code),{code:message.error.code}))};
 ipcRenderer.on(RESULT,(_event,message)=>settleResult(message));
 const run=async(channel,payload)=>{const nonce=nonceFactory();if(operations.has(nonce))throw Error('NONCE_REUSE');let resolve,reject;const done=new Promise((a,b)=>{resolve=a;reject=b}),op={nonce,ack:false,operationId:null,done:false,resolve,reject,pendingResult:null,pendingProgress:[]};operations.set(nonce,op);try{const ack=await ipcRenderer.invoke(channel,structuredClone({...payload,nonce}));if(!ack||ack.nonce!==nonce||typeof ack.operationId!=='string')throw Error('INVALID_OPERATION_ACK');op.operationId=ack.operationId;op.ack=true;for(const replay of op.pendingProgress.splice(0))replay();if(op.pendingResult)settleResult(op.pendingResult);return await done}catch(error){operations.delete(nonce);throw error}};
 const cancel=async()=>{const candidates=[...operations.values()].filter(candidate=>candidate.ack&&!candidate.done);if(candidates.length!==1)throw Object.assign(Error('OPERATION_OWNER_MISMATCH'),{code:'OPERATION_OWNER_MISMATCH'});const op=candidates[0],response=await ipcRenderer.invoke('folder-analyzer:cancel',{operationId:op.operationId,nonce:op.nonce});return Object.freeze({accepted:response&&response.accepted===true})};
 // 'trash'/'delete'/'move-files' act on an extra folder (extraRelative; 'move-files' also takes
 // its destination -- a conforming folder -- in folderRelative); the newer
 // 'rename-folder' (a no-hyphen machine folder -- see core.js's parseSubjobName fallback --
 // to its canonical name) and 'rename-file' (an individual PLC/Schema file that fails the
 // content rule -- see core.js's validateRequiredFiles -- to a name the user confirms, usually
 // starting from the app's own suggestion) act on folderRelative[/oldName/targetName] instead.
 // Each shape is validated on its own branch and every field the other shape doesn't use is
 // forced to null, mirroring exactly what ipc-controller.js's own manualAction handler
 // re-validates server-side -- this bridge narrows what the renderer can even attempt to send,
 // it isn't the source of truth for what's safe.
 const manualAction=request=>{
  const reject=()=>Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));
  if(!request||typeof request!=='object'||Array.isArray(request))return reject();
  if(typeof request.jobId!=='string'||!/^j-[a-f0-9]{24}$/.test(request.jobId))return reject();
  if(!['move-files','trash','delete','rename-folder','rename-entry','rename-file'].includes(request.manualAction))return reject();
  if(request.manualAction==='move-files'||request.manualAction==='trash'||request.manualAction==='delete'){
   const extraOk=typeof request.extraRelative==='string'&&request.extraRelative.length>0&&request.extraRelative.length<=2000;
   const missingOk=request.missingRelative===null||request.missingRelative===undefined;
   const moveFiles=request.manualAction==='move-files';
   const destinationOk=moveFiles?typeof request.folderRelative==='string'&&request.folderRelative.length>0&&request.folderRelative.length<=2000:(request.folderRelative===null||request.folderRelative===undefined);
   if(!extraOk||!missingOk||!destinationOk)return reject();
   return run('folder-analyzer:manual-action',{jobId:request.jobId,manualAction:request.manualAction,extraRelative:request.extraRelative,missingRelative:null,folderRelative:moveFiles?request.folderRelative:null,oldName:null,targetName:null});
  }
  // 'rename-entry' with folderRelative '' = rename the job root itself.
  if(request.manualAction==='rename-entry'){
   if(typeof request.folderRelative!=='string'||request.folderRelative.length>2000)return reject();
   return run('folder-analyzer:manual-action',{jobId:request.jobId,manualAction:'rename-entry',extraRelative:null,missingRelative:null,folderRelative:request.folderRelative,oldName:null,targetName:null});
  }
  if(typeof request.folderRelative!=='string'||!request.folderRelative||request.folderRelative.length>2000)return reject();
  if(request.manualAction==='rename-folder'){
   return run('folder-analyzer:manual-action',{jobId:request.jobId,manualAction:'rename-folder',extraRelative:null,missingRelative:null,folderRelative:request.folderRelative,oldName:null,targetName:null});
  }
  const nameOk=typeof request.oldName==='string'&&request.oldName.length>0&&request.oldName.length<=255&&typeof request.targetName==='string'&&request.targetName.length>0&&request.targetName.length<=255&&request.targetName!==request.oldName;
  if(!nameOk)return reject();
  return run('folder-analyzer:manual-action',{jobId:request.jobId,manualAction:'rename-file',extraRelative:null,missingRelative:null,folderRelative:request.folderRelative,oldName:request.oldName,targetName:request.targetName});
 };
 const ignoreExtra=request=>{const base=request&&typeof request==='object'&&!Array.isArray(request)&&typeof request.jobId==='string'&&/^j-[a-f0-9]{24}$/.test(request.jobId)&&['add','remove','list'].includes(request.action);if(!base)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));const payload={nonce:nonceFactory(),action:request.action,jobId:request.jobId};if(request.action==='add'){if(typeof request.jobDisplayName!=='string'||!request.jobDisplayName||typeof request.relative!=='string'||!request.relative)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));payload.jobDisplayName=request.jobDisplayName;payload.relative=request.relative}else if(request.action==='remove'){if(typeof request.relative!=='string'||!request.relative)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));payload.relative=request.relative}if(request.kind!==undefined&&request.action!=='list'){if(!['extra','content-warning','missing','rename'].includes(request.kind))return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));payload.kind=request.kind}return ipcRenderer.invoke('folder-analyzer:ignore-extra',payload)};
 // Relative may legitimately be '' (a job-root row), unlike every other channel's relative-path field.
 const openFolder=request=>{const valid=request&&typeof request==='object'&&!Array.isArray(request)&&typeof request.jobId==='string'&&/^j-[a-f0-9]{24}$/.test(request.jobId)&&typeof request.relative==='string'&&request.relative.length<=2000;if(!valid)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));return ipcRenderer.invoke('folder-analyzer:open-folder',{nonce:nonceFactory(),jobId:request.jobId,relative:request.relative})};
 // Same {mode,jobId} shape as align (and the same validation), but a plain read -- no run()
 // nonce/ack/progress tracking, like ignoreExtra/openFolder above.
 const previewAlign=request=>{const keys=request&&typeof request==='object'&&!Array.isArray(request)?Object.keys(request):[];const all=keys.length===1&&keys[0]==='mode'&&request.mode==='all',selected=keys.length===2&&keys.includes('mode')&&keys.includes('jobId')&&request.mode==='selected'&&typeof request.jobId==='string'&&/^j-[a-f0-9]{24}$/.test(request.jobId);if(!all&&!selected)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));return ipcRenderer.invoke('folder-analyzer:preview-align',{nonce:nonceFactory(),...request})};
 return Object.freeze({select:role=>{if(!['template','target','schema-report'].includes(role))return Promise.reject(Object.assign(Error('INVALID_SELECTION_ROLE'),{code:'INVALID_SELECTION_ROLE'}));return ipcRenderer.invoke('folder-analyzer:select-root',{role})},analyze:request=>{if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).length!==3||Object.keys(request).some(key=>!['templateSelectionId','targetSelectionId','mode'].includes(key)))return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));return run('folder-analyzer:analyze',request)},align:request=>{const keys=request&&typeof request==='object'&&!Array.isArray(request)?Object.keys(request):[];const all=keys.length===1&&keys[0]==='mode'&&request.mode==='all',selected=keys.length===2&&keys.includes('mode')&&keys.includes('jobId')&&request.mode==='selected'&&typeof request.jobId==='string'&&/^j-[a-f0-9]{24}$/.test(request.jobId);if(!all&&!selected)return Promise.reject(Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'}));return run('folder-analyzer:align',request)},manualAction,ignoreExtra,openFolder,previewAlign,cancel,subscribeProgress:listener=>{if(typeof listener!=='function')throw new TypeError('listener');let off=false;const wrapper=(_event,value)=>{const op=value&&operations.get(value.nonce);if(!op||op.done)return;if(!op.ack){op.pendingProgress.push(()=>wrapper(_event,structuredClone(value)));return}if(value.operationId!==op.operationId)return;const safe=structuredClone(value);delete safe.nonce;delete safe.operationId;listener(safe)};ipcRenderer.on(PROGRESS,wrapper);return()=>{if(off)return;off=true;ipcRenderer.removeListener(PROGRESS,wrapper)}}})
}
if(process.versions.electron){const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('folderAnalyzerDesktop',createPreloadApi(ipcRenderer))}
module.exports={createPreloadApi};
