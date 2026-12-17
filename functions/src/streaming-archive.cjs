'use strict';

// Format v2: flux de trames indépendamment authentifiées; aucune archive ou
// capture complète n'est conservée en mémoire. Les limites sont intentionnelles.
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {stringify}=require('./json-fidele.cjs');
const {protectFile}=require('./private-files.cjs');
const {verifyFields}=require('./parcours.cjs');

const MAGIC=Buffer.from('V96STRM2','ascii');
const HEADER_BYTES=MAGIC.length+16+4;
const TAG_BYTES=16;
const MAX_FRAME_BYTES=2*1024*1024;
const DEFAULT_LIMITS=Object.freeze({
  pageSize:25,
  maxCollections:4096,
  maxFragmentGroups:20000,
  maxDocuments:5000000,
  maxMissing:1000000,
  maxPages:100000,
  maxDepth:64,
  maxLogicalBytes:4*1024*1024*1024,
  maxArchiveBytes:8*1024*1024*1024,
  minDiskFreeBytes:2*1024*1024*1024,
  maxFrameBytes:MAX_FRAME_BYTES,
  maxRssBytes:512*1024*1024,
  maxHeapUsedBytes:256*1024*1024,
  maxExternalBytes:256*1024*1024,
  minSystemFreeBytes:512*1024*1024
});
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function validLimits(input={}) {
  const out={...DEFAULT_LIMITS,...input};
  for(const key of Object.keys(DEFAULT_LIMITS)) {
    if(!Number.isSafeInteger(out[key])||out[key]<=0) throw Error(`Limite streaming invalide: ${key}`);
  }
  if(out.pageSize>1000||out.maxFrameBytes>MAX_FRAME_BYTES) throw Error('Limite streaming supérieure au plafond codé');
  return out;
}
function assertMemoryBudget(limits) {
  const m=process.memoryUsage(),free=os.freemem();
  if(m.rss>limits.maxRssBytes) throw Error('Arrêt sécurité: seuil RSS dépassé');
  if(m.heapUsed>limits.maxHeapUsedBytes) throw Error('Arrêt sécurité: seuil heap dépassé');
  if(m.external>limits.maxExternalBytes) throw Error('Arrêt sécurité: seuil mémoire externe dépassé');
  if(free<limits.minSystemFreeBytes) throw Error('Arrêt sécurité: mémoire système libre sous le seuil');
}
function assertDiskBudget(directory,limits,additionalBytes=0) {
  let free;
  try {const stat=fs.statfsSync(directory);free=stat.bavail*stat.bsize;}
  catch {throw Error('Arrêt sécurité: espace disque disponible non mesurable');}
  if(free-additionalBytes<limits.minDiskFreeBytes) throw Error('Arrêt sécurité: réserve minimale d’espace disque atteinte');
  return free;
}
function parseRoot(root) {
  const match=typeof root==='string'&&root.match(/^projects\/([^/]+)\/databases\/([^/]+)\/documents$/);
  if(!match) throw Error('Racine Firestore invalide');
  return {project:match[1],database:match[2]};
}
function deriveKey(password,salt) {
  if(typeof password!=='string'||password.length<16) throw Error('Phrase secrète absente ou trop courte');
  return crypto.scryptSync(password,salt,32);
}
function counterBytes(counter) {
  const out=Buffer.alloc(8);
  out.writeBigUInt64BE(counter);
  return out;
}
function nonceFor(prefix,counter) {return Buffer.concat([prefix,counterBytes(counter)]);}
function aadFor(counter) {return Buffer.concat([MAGIC,counterBytes(counter)]);}
function writeAll(fd,buffer) {
  let offset=0;
  while(offset<buffer.length) offset+=fs.writeSync(fd,buffer,offset,buffer.length-offset);
}
function fileSha256(file) {
  const fd=fs.openSync(file,'r'),hash=crypto.createHash('sha256'),buffer=Buffer.allocUnsafe(64*1024);
  try {
    let n;
    while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0) hash.update(buffer.subarray(0,n));
    return hash.digest('hex');
  } finally {fs.closeSync(fd);}
}
function readExact(fd,length,allowEof=false) {
  const out=Buffer.allocUnsafe(length);let offset=0;
  while(offset<length) {
    const n=fs.readSync(fd,out,offset,length-offset,null);
    if(n===0) {
      if(allowEof&&offset===0) return null;
      throw Error('Archive streaming tronquée');
    }
    offset+=n;
  }
  return out;
}
function frameBytes(record) {
  const bytes=Buffer.from(stringify(record)+'\n');
  if(bytes.length>MAX_FRAME_BYTES) throw Error('Enregistrement supérieur au plafond de trame');
  return bytes;
}
function encryptFrame(fd,key,prefix,counter,plain) {
  const nonce=nonceFor(prefix,counter),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(aadFor(counter));
  const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]);
  const length=Buffer.alloc(4);length.writeUInt32BE(encrypted.length);
  try {writeAll(fd,length);writeAll(fd,encrypted);writeAll(fd,cipher.getAuthTag());}
  finally {encrypted.fill(0);}
}
function decryptFrame(fd,key,prefix,counter,limits) {
  const lengthBytes=readExact(fd,4,true);
  if(!lengthBytes) return null;
  const length=lengthBytes.readUInt32BE();
  if(length<1||length>limits.maxFrameBytes) throw Error('Taille de trame invalide');
  const encrypted=readExact(fd,length),tag=readExact(fd,TAG_BYTES);
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,nonceFor(prefix,counter));
  decipher.setAAD(aadFor(counter));decipher.setAuthTag(tag);
  const plain=Buffer.concat([decipher.update(encrypted),decipher.final()]);
  if(plain.length>limits.maxFrameBytes||plain[plain.length-1]!==0x0a) {
    plain.fill(0);
    throw Error('Trame invalide');
  }
  let record;
  try {record=JSON.parse(plain.toString('utf8',0,plain.length-1));}
  catch {plain.fill(0);throw Error('Enregistrement JSON invalide');}
  return {record,plain};
}
async function *collectionIds(api,parent,limits,state) {
  let token;const ids=[],seenTokens=new Set();
  do {
    const page=await api.collectionIds(parent,token);
    if(!page||!Array.isArray(page.collectionIds||[])) throw Error('Page de collections invalide');
    for(const id of page.collectionIds||[]) {
      if(typeof id!=='string'||!id||id.includes('/')) throw Error('Identifiant de collection invalide');
      ids.push(id);
      if(ids.length>limits.maxCollections||++state.collections>limits.maxCollections) throw Error('Plafond de collections dépassé');
    }
    token=page.nextPageToken;
    if(token!==undefined&&(typeof token!=='string'||!token||seenTokens.has(token))) throw Error('Pagination collections invalide');
    if(token&&seenTokens.size>=limits.maxPages) throw Error('Plafond de pages de collections dépassé');
    if(token) seenTokens.add(token);
  } while(token);
  if(new Set(ids).size!==ids.length) throw Error('Collection dupliquée');
  ids.sort();
  yield* ids;
}
function snapshotDocument(doc,collection,lastName) {
  if(!doc||typeof doc.name!=='string'||!doc.name.startsWith(collection+'/')||doc.name.slice(collection.length+1).includes('/')) throw Error('Document hors collection ou chemin invalide');
  if(lastName&&doc.name<=lastName) throw Error('Documents REST non strictement ordonnés ou dupliqués');
  if(!doc.createTime&&!doc.updateTime&&!doc.fields) return {missing:true};
  if(!doc.createTime||!doc.updateTime) throw Error('Métadonnées manquantes');
  if(!doc.fields||typeof doc.fields!=='object'||Array.isArray(doc.fields)) throw Error('Champs REST invalides');
  verifyFields(doc.fields);
  return {missing:false};
}
class FragmentInspector {
  constructor(root,limits) {
    this.root=root;this.limits=limits;this.groups=new Map();this.byDocument=new Map();this.preparations=new Map();
    this.result={total:0,unverifiable:0,orphan:0,checked:0,errors:0};
  }
  group(id,version) {
    const key=`${id}\0${version}`;
    if(!this.groups.has(key)) {
      if(this.groups.size>=this.limits.maxFragmentGroups) throw Error('Plafond des groupes de fragments dépassé');
      const value={id,version,count:0,bytes:0,next:0,hash:crypto.createHash('sha256'),valid:true,owner:false,preparation:null};
      this.groups.set(key,value);
      if(!this.byDocument.has(id)) this.byDocument.set(id,new Set());
      this.byDocument.get(id).add(key);
    }
    return this.groups.get(key);
  }
  add(document) {
    const {name,fields={}}=document;
    const chunksPath=`${this.root}/documentChunks/`,docsPath=`${this.root}/documents/`,prepPath=`${this.root}/personFilePreparations/`;
    if(name.startsWith(docsPath)&&!name.slice(docsPath.length).includes('/')) {
      for(const key of this.byDocument.get(name.slice(docsPath.length))||[]) this.groups.get(key).owner=true;
    }
    if(name.startsWith(prepPath)&&!name.slice(prepPath.length).includes('/')) {
      const id=fields.documentId?.stringValue,version=fields.version?.stringValue;
      const count=fields.chunkCount?.integerValue,size=fields.size?.integerValue,hash=fields.sha256?.stringValue;
      if(id&&version&&/^\d+$/.test(count||'')&&/^\d+$/.test(size||'')&&/^[a-f0-9]{64}$/.test(hash||'')) {
        const key=`${id}\0${version}`;
        if(!this.preparations.has(key)&&this.preparations.size>=this.limits.maxFragmentGroups) throw Error('Plafond des préparations de fragments dépassé');
        const prep={count:Number(count),size:Number(size),sha256:hash};
        this.preparations.set(key,prep);
        const group=this.groups.get(key);if(group) group.preparation=prep;
      }
    }
    if(!name.startsWith(chunksPath)||name.slice(chunksPath.length).includes('/')) return;
    this.result.total++;
    const id=fields.documentId?.stringValue,version=fields.version?.stringValue,indexText=fields.index?.integerValue,data=fields.data?.bytesValue;
    if(!id||!version||!/^\d+$/.test(indexText||'')||typeof data!=='string') {this.result.unverifiable++;return;}
    const index=Number(indexText),group=this.group(id,version),expected=`${chunksPath}${id}_${version}_${String(index).padStart(4,'0')}`;
    if(!Number.isSafeInteger(index)||index<0||index>=10000||name!==expected) {group.valid=false;this.result.errors++;}
    if(index!==group.next) {group.valid=false;this.result.errors++;}
    group.next=Math.max(group.next,index+1);group.count++;
    const bytes=Buffer.from(data,'base64');
    try {group.bytes+=bytes.length;group.hash.update(bytes);}
    finally {bytes.fill(0);}
  }
  finish() {
    for(const [key,prep] of this.preparations) {
      const group=this.groups.get(key);
      if(!group) {if(prep.count>0||prep.size>0)this.result.errors++;continue;}
      group.preparation=prep;
    }
    for(const [key,group] of this.groups) {
      if(!group.owner&&!group.preparation)this.result.orphan++;
      if(group.valid)this.result.checked++;
      const digest=group.hash.digest('hex');
      if(group.preparation&&(group.count!==group.preparation.count||group.bytes!==group.preparation.size||digest!==group.preparation.sha256))this.result.errors++;
    }
    return {...this.result};
  }
}
async function *snapshotRecords(api,root,options={}) {
  const scope={...parseRoot(root),root};
  const limits=validLimits(options),state={collections:0,documents:0,missing:0,logicalBytes:0};
  const active=new Set();
  async function *parent(parentPath,depth) {
    if(depth>limits.maxDepth) throw Error('Profondeur récursive maximale dépassée');
    if(active.has(parentPath)) throw Error('Cycle de chemins détecté');
    active.add(parentPath);
    try {
      const ids=[];
        for await(const id of collectionIds(api,parentPath,limits,state)) ids.push(id);
      for(const id of ids) {
        assertMemoryBudget(limits);
        const collection=`${parentPath}/${id}`;
        yield {kind:'collection',path:collection};
        let token,lastName='';
        const seenTokens=new Set();
        do {
          const page=await api.documents(parentPath,id,token,limits.pageSize);
          assertMemoryBudget(limits);
          if(!page||!Array.isArray(page.documents||[])) throw Error('Page documentaire invalide');
          const children=[];
          for(const doc of page.documents||[]) {
            assertMemoryBudget(limits);
            const checked=snapshotDocument(doc,collection,lastName);
            lastName=doc.name;
            const record=checked.missing?{kind:'missing',name:doc.name}:{kind:'document',document:doc};
            const size=frameBytes(record).length;
            if(size>limits.maxFrameBytes) throw Error('Enregistrement supérieur au plafond de trame');
            state.logicalBytes+=size;
            if(state.logicalBytes>limits.maxLogicalBytes) throw Error('Plafond du volume logique dépassé');
            if(checked.missing) {
              if(++state.missing>limits.maxMissing) throw Error('Plafond de parents absents dépassé');
            } else if(++state.documents>limits.maxDocuments) throw Error('Plafond de documents dépassé');
            yield record;
            children.push(doc.name);
          }
          token=page.nextPageToken;
          if(token!==undefined&&(typeof token!=='string'||!token||seenTokens.has(token))) throw Error('Pagination documentaire invalide');
          if(token&&seenTokens.size>=limits.maxPages) throw Error('Plafond de pages documentaires dépassé');
          if(token) seenTokens.add(token);
          for(const name of children) yield* parent(name,depth+1);
        } while(token);
      }
    } finally {active.delete(parentPath);}
  }
  const totals={collections:0,documents:0,missing:0,logicalBytes:0};
  const overall=crypto.createHash('sha256'),perCollection=new Map(),fragments=new FragmentInspector(root,limits);
  for await(const record of parent(root,0)) {
    const encoded=frameBytes(record);
    overall.update(encoded);
    if(record.kind==='collection') {
      if(perCollection.size>=limits.maxCollections) throw Error('Plafond d’inventaire par collection dépassé');
      perCollection.set(record.path,{count:0,hash:crypto.createHash('sha256')});
      totals.collections++;
    } else if(record.kind==='missing') totals.missing++;
    else {
      totals.documents++;
      const collection=record.document.name.slice(0,record.document.name.lastIndexOf('/'));
      const info=perCollection.get(collection);
      if(!info) throw Error('Document reçu avant son inventaire de collection');
      info.count++;info.hash.update(encoded);
      fragments.add(record.document);
    }
    totals.logicalBytes+=encoded.length;
    yield record;
  }
  const inventory={algorithm:'sha256',collectionCount:totals.collections,documentCount:totals.documents,missingParentCount:totals.missing,logicalBytes:totals.logicalBytes,transcriptSHA256:overall.digest('hex'),perCollection:Object.fromEntries([...perCollection].sort(([a],[b])=>a.localeCompare(b)).map(([name,value])=>[name,{documents:value.count,sha256:value.hash.digest('hex')}]))};
  yield {kind:'manifest',version:2,...scope,inventory,diagnostic:{fragments:fragments.finish(),limits:'Références natives non calculées; analyse métier exhaustive hors périmètre'}};
}
async function summarize(api,root,options={}) {
  let manifest;
  for await(const record of snapshotRecords(api,root,options)) if(record.kind==='manifest') manifest=record;
  return manifest;
}
function createEncryptedTemp(destination,password) {
  const temp=path.join(path.dirname(destination),`.${path.basename(destination)}.partial-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  const fd=fs.openSync(temp,'wx',0o600);
  try {
    protectFile(temp);
    const salt=crypto.randomBytes(16),prefix=crypto.randomBytes(4),key=deriveKey(password,salt);
    writeAll(fd,Buffer.concat([MAGIC,salt,prefix]));
    return {temp,fd,salt,prefix,key,counter:0n};
  } catch(error) {
    try {fs.closeSync(fd);}catch{}
    try {fs.unlinkSync(temp);}catch{}
    throw error;
  }
}
function writeRecord(writer,record,limits) {
  const plain=frameBytes(record);
  try {
    if(plain.length>limits.maxFrameBytes) throw Error('Enregistrement supérieur au plafond de trame');
    const frameBytesOnDisk=4+plain.length+TAG_BYTES;
    const current=fs.fstatSync(writer.fd).size;
    if(current+frameBytesOnDisk>limits.maxArchiveBytes) throw Error('Plafond de taille archive dépassé');
    assertDiskBudget(path.dirname(writer.temp),limits,frameBytesOnDisk);
    encryptFrame(writer.fd,writer.key,writer.prefix,writer.counter++,plain);
  } finally {plain.fill(0);}
}
async function writeCapture(api,root,destination,password,options={}) {
  const limits=validLimits(options);
  assertDiskBudget(path.dirname(destination),limits,limits.maxArchiveBytes);
  const writer=createEncryptedTemp(destination,password);
  let footerSeen=false;
  try {
    for await(const record of snapshotRecords(api,root,limits)) {
      if(record.kind==='manifest') footerSeen=true;
      writeRecord(writer,record,limits);
    }
    if(!footerSeen) throw Error('Manifeste absent');
    fs.fsyncSync(writer.fd);fs.closeSync(writer.fd);writer.fd=undefined;
    writer.key.fill(0);
    return {temp:writer.temp,inventory:await verifyFile(writer.temp,password,{...options,expectedRoot:root}),sha256:fileSha256(writer.temp),bytes:fs.statSync(writer.temp).size};
  } catch(error) {
    if(writer.fd!==undefined) try{fs.closeSync(writer.fd);}catch{}
    writer.key.fill(0);
    try{fs.unlinkSync(writer.temp);}catch{}
    throw error;
  }
}
function openReader(file,password,options={}) {
  const limits=validLimits(options),fd=fs.openSync(file,'r');
  try {
    const header=readExact(fd,HEADER_BYTES);
    if(!header.subarray(0,MAGIC.length).equals(MAGIC)) throw Error('Format streaming inconnu');
    const salt=header.subarray(MAGIC.length,MAGIC.length+16),prefix=header.subarray(MAGIC.length+16);
    return {fd,key:deriveKey(password,salt),prefix,limits,counter:0n,closed:false};
  } catch(error) {fs.closeSync(fd);throw error;}
}
function nextRecord(reader) {
  const frame=decryptFrame(reader.fd,reader.key,reader.prefix,reader.counter++,reader.limits);
  return frame;
}
function validateRecord(record,state,limits,expectedProject) {
  assertMemoryBudget(limits);
  if(!record||typeof record!=='object'||typeof record.kind!=='string') throw Error('Enregistrement de type invalide');
  if(state.manifest) throw Error('Données après le manifeste');
  if(record.kind==='collection') {
    if(typeof record.path!=='string'||!state.root||!record.path.startsWith(state.root+'/')||state.collections.has(record.path)||state.collections.size>=limits.maxCollections) throw Error('Collection invalide ou dupliquée');
    state.collections.add(record.path);
    state.perCollection.set(record.path,{count:0,hash:crypto.createHash('sha256')});
    const bytes=frameBytes(record);state.overall.update(bytes);state.logicalBytes+=bytes.length;
    if(state.logicalBytes>limits.maxLogicalBytes) throw Error('Plafond logique de vérification dépassé');
  } else if(record.kind==='document') {
    if(!record.document||typeof record.document.name!=='string') throw Error('Document invalide');
    const collection=record.document.name.slice(0,record.document.name.lastIndexOf('/'));
    if(!state.collections.has(collection)) throw Error('Document hors inventaire de collections');
    const checked=snapshotDocument(record.document,collection,state.lastName.get(collection)||'');
    if(checked.missing) throw Error('Document manquant encodé comme document présent');
    const p=state.perCollection.get(collection),bytes=frameBytes(record);
    state.lastName.set(collection,record.document.name);
    state.overall.update(bytes);p.hash.update(bytes);p.count++;
    state.fragments.add(record.document);
    state.documents++;state.logicalBytes+=bytes.length;
    if(state.documents>limits.maxDocuments||state.logicalBytes>limits.maxLogicalBytes) throw Error('Plafond de vérification dépassé');
  } else if(record.kind==='missing') {
    if(typeof record.name!=='string') throw Error('Parent absent invalide');
    const collection=record.name.slice(0,record.name.lastIndexOf('/'));
    if(!state.collections.has(collection)||record.name.slice(collection.length+1).includes('/')) throw Error('Parent absent hors collection');
    const bytes=frameBytes(record);state.overall.update(bytes);state.logicalBytes+=bytes.length;state.missing++;
    if(state.missing>limits.maxMissing) throw Error('Plafond de parents absents dépassé');
    if(state.logicalBytes>limits.maxLogicalBytes) throw Error('Plafond logique de vérification dépassé');
  } else if(record.kind==='manifest') {
    const scope=parseRoot(record.root);
    if(record.root!==state.root||record.project!==scope.project||record.database!==scope.database||record.project!==state.project||record.database!==state.database||(expectedProject&&record.project!==expectedProject)) throw Error('Projet/base de l’archive invalide');
    const actual={algorithm:'sha256',collectionCount:state.collections.size,documentCount:state.documents,missingParentCount:state.missing,logicalBytes:state.logicalBytes,transcriptSHA256:state.overall.digest('hex'),perCollection:Object.fromEntries([...state.collections].sort((a,b)=>a.localeCompare(b)).map(name=>{const p=state.perCollection.get(name)||{count:0,hash:crypto.createHash('sha256')};return [name,{documents:p.count,sha256:p.hash.digest('hex')}]}))};
    if(record.version!==2||stringify(record.inventory)!==stringify(actual)) throw Error('Manifeste streaming invalide');
    const diagnostic={fragments:state.fragments.finish(),limits:'Références natives non calculées; analyse métier exhaustive hors périmètre'};
    if(stringify(record.diagnostic)!==stringify(diagnostic)) throw Error('Diagnostic de fragments invalide');
    state.manifest=record;return;
  } else throw Error('Type de trame streaming inconnu');
}
function newVerifyState(fileRoot,limits) {
  const {project,database}=parseRoot(fileRoot);
  return {root:fileRoot,project,database,collections:new Set(),perCollection:new Map(),lastName:new Map(),documents:0,missing:0,logicalBytes:0,overall:crypto.createHash('sha256'),fragments:new FragmentInspector(fileRoot,limits),manifest:null};
}
function closeReader(reader) {
  if(reader.closed)return;
  reader.key.fill(0);fs.closeSync(reader.fd);reader.closed=true;
}
function verifyFile(file,password,options={}) {
  const reader=openReader(file,password,options),state=newVerifyState(options.expectedRoot||`projects/${options.expectedProject||'demo-b3b-local'}/databases/(default)/documents`,reader.limits);
  try {
    for(;;) {
      const frame=nextRecord(reader);
      if(!frame) break;
      try {validateRecord(frame.record,state,reader.limits,options.expectedProject);}
      finally {frame.plain.fill(0);}
    }
    if(!state.manifest) throw Error('Archive streaming tronquée: manifeste absent');
    if(fs.readSync(reader.fd,Buffer.alloc(1),0,1,null)!==0) throw Error('Octets après le manifeste');
    return state.manifest;
  } finally {closeReader(reader);}
}
async function *recoverRecords(file,password,options={}) {
  const initialSha=fileSha256(file);
  verifyFile(file,password,options);
  const reader=openReader(file,password,options);
  try {
    for(;;) {
      const frame=nextRecord(reader);if(!frame) break;
      const {record,plain}=frame;
      try {validateRecord(record,reader._state||(reader._state=newVerifyState(options.expectedRoot||`projects/${options.expectedProject||'demo-b3b-local'}/databases/(default)/documents`,reader.limits)),reader.limits,options.expectedProject);}
      finally {plain.fill(0);}
      if(record.kind==='document'||record.kind==='missing'||record.kind==='collection') yield record;
    }
    if(fileSha256(file)!==initialSha) throw Error('Archive modifiée pendant la récupération');
  } finally {closeReader(reader);}
}
function publishEncryptedTemp(temp,destination) {
  let linked=false;
  try {
    fs.linkSync(temp,destination);linked=true;fs.unlinkSync(temp);
    return {bytes:fs.statSync(destination).size,sha256:fileSha256(destination)};
  } catch(error) {
    if(linked) try{fs.unlinkSync(destination);}catch{}
    try{fs.unlinkSync(temp);}catch{}
    throw error;
  }
}
module.exports={MAGIC,DEFAULT_LIMITS,snapshotRecords,summarize,writeCapture,verifyFile,recoverRecords,publishEncryptedTemp,fileSha256,assertMemoryBudget,assertDiskBudget};
