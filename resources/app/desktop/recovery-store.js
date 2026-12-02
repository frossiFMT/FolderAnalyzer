'use strict';
const DIR='.folder-analyzer-recovery';
const ORDER=['intent','destination-committed','source-cleanup','audit-committed','completed'];
function csvCell(value){let s=String(value??'').replace(/\r?\n/g,' ');if(/^[\u0000-\u0020]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function safeId(id){const s=String(id??'');if(!/^[A-Za-z0-9_-]{1,96}$/.test(s))throw new Error('invalid_operation_id');return s;}
function errorCode(error){if(error&&typeof error.semanticCode==='string')return error.semanticCode;if(error&&typeof error.code==='string')return error.code;const message=String(error&&error.message||'').toLowerCase();if(message==='not_found'||message==='missing')return'NOT_FOUND';if(message==='exists')return'DESTINATION_EXISTS';return null;}
class RecoveryStore {
 constructor(adapter,rootToken){this.a=adapter;this.root=rootToken;this.tail=Promise.resolve();this.ready=null;}
 async exists(path){try{await this.a.operation('queryIdentity',this.root,{path});return true;}catch(error){if(errorCode(error)==='NOT_FOUND')return false;throw error;}}
 async createOnce(path,op,extra={}){try{await this.a.operation(op,this.root,{path,...extra});return{created:true};}catch(e){if(await this.exists(path))return{created:false};throw e;}}
 ensureReady(){return this.ready||(this.ready=this.createOnce(DIR,'createDirectoryNew'));}
 path(id,state){return `${DIR}\\${safeId(id)}-${state}.json`;}
 async receipt(id,state,details={}){if(![...ORDER,'conflict','audit-pending'].includes(state))throw new Error('invalid_recovery_state');await this.ensureReady();return this.createOnce(this.path(id,state),'writeReceipt',{content:JSON.stringify({version:1,id:safeId(id),state,details})});}
 async recover(id){await this.ensureReady();const states={};for(const s of [...ORDER,'conflict','audit-pending'])states[s]=await this.exists(this.path(id,s));let current=null;for(const s of ORDER)if(states[s])current=s;return{id:safeId(id),current,states,terminal:states.completed||states.conflict};}
 appendCsvOnce(path,id,row){const content=[id,...row].map(csvCell).join(';')+'\r\n';const next=this.tail.then(()=>this.a.operation('appendCsvOnce',this.root,{path,operationId:id,content}));this.tail=next.catch(()=>{});return next;}
 async runOperation(spec){const id=safeId(spec.id);let s=await this.recover(id);if(s.states.conflict)throw new Error('durable_merge_conflict');if(s.states.completed)return s;
  await this.receipt(id,'intent',spec.intent||{});s=await this.recover(id);
  if(!s.states['destination-committed']){try{await spec.commitDestination();}catch(e){const owned=spec.verifyDestination&&await spec.verifyDestination();if(!owned){const code=errorCode(e);if(['DESTINATION_EXISTS','DESTINATION_IDENTITY_MISMATCH','SOURCE_IDENTITY_MISMATCH'].includes(code))await this.receipt(id,'conflict',{code,message:String(e&&e.message||e)});throw e;}}await this.receipt(id,'destination-committed');}
  s=await this.recover(id);if(!s.states['source-cleanup']){await spec.cleanupSource();await this.receipt(id,'source-cleanup');}
  s=await this.recover(id);if(!s.states['audit-committed']){await this.receipt(id,'audit-pending',{path:spec.auditPath,row:spec.auditRow});await this.appendCsvOnce(spec.auditPath,id,spec.auditRow);await this.receipt(id,'audit-committed');}
  await this.receipt(id,'completed');return this.recover(id);
 }
}
module.exports={RecoveryStore,csvCell,ORDER};
