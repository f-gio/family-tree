'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const shaFile=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function verifyFile(file,expectedSHA256) {
  const actual=shaFile(file);
  if(typeof expectedSHA256!=='string'||actual!==expectedSHA256) throw Error('Empreinte de fichier absente ou différente');
  return {bytes:fs.statSync(file).size,sha256:actual};
}
function run(command,args) {
  return execFileSync(command,args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
}
function protectFile(file) {
  if(process.platform!=='win32') {
    fs.chmodSync(file,0o600);
    return {platform:process.platform,verified:true,method:'mode-0600'};
  }
  const identity=run('powershell.exe',['-NoProfile','-NonInteractive','-Command','[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value']).trim();
  if(!/^S-1-\d+(?:-\d+)+$/.test(identity)) throw Error('Impossible de résoudre le SID du propriétaire courant');
  run('icacls.exe',[file,'/inheritance:r','/grant:r',`*${identity}:(F)`,'*S-1-5-18:(F)']);
  const literal=file.replace(/'/g,"''");
  const script=`$p=Get-Acl -LiteralPath '${literal}'; $r=@($p.Access | ForEach-Object { [pscustomobject]@{ Sid=$_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value; Inherited=$_.IsInherited; Type=$_.AccessControlType.ToString(); Rights=$_.FileSystemRights.ToString() } }); ConvertTo-Json -InputObject $r -Compress`;
  const actual=JSON.parse(run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script]));
  const entries=Array.isArray(actual)?actual:[actual];
  if(entries.length!==2||entries.some(x=>x.Inherited||x.Type!=='Allow'||x.Rights!=='FullControl')||!entries.some(x=>x.Sid===identity)||!entries.some(x=>x.Sid==='S-1-5-18')) throw Error('ACL du fichier non privée ou non vérifiable');
  return {platform:'win32',verified:true,method:'icacls-owner-and-system',ownerSid:identity};
}
function copyVerified(source,destination,expectedSHA256) {
  verifyFile(source,expectedSHA256);
  fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
  try {
    protectFile(destination);
    return verifyFile(destination,expectedSHA256);
  } catch(error) {
    try {fs.unlinkSync(destination);} catch {}
    throw error;
  }
}
function writeArchiveAtomic(destination,bytes,verify,options={}) {
  const partial=path.join(path.dirname(destination),`.${path.basename(destination)}.partial-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  let fd,linked=false;
  try {
    fd=fs.openSync(partial,'wx',0o600);
    protectFile(partial);
    if(options.beforeWrite) options.beforeWrite(partial);
    fs.writeFileSync(fd,bytes);
    if(options.afterWrite) options.afterWrite(partial);
    fs.fsyncSync(fd);
    fs.closeSync(fd);fd=undefined;
    verify(partial);
    if(options.afterVerify) options.afterVerify(partial);
    fs.linkSync(partial,destination);
    linked=true;
    fs.unlinkSync(partial);
    verify(destination);
    return {bytes:fs.statSync(destination).size,sha256:shaFile(destination)};
  } catch(error) {
    if(fd!==undefined) {try{fs.closeSync(fd);}catch{}}
    try {fs.unlinkSync(partial);}catch{}
    if(linked) {try{fs.unlinkSync(destination);}catch{}}
    throw error;
  }
}
module.exports={protectFile,copyVerified,shaFile,verifyFile,writeArchiveAtomic};
