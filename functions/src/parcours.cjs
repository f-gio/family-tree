'use strict';
// Prototype pur : aucun accès réseau, fichier ou identifiant d'authentification.
// NE CONSTITUE PAS un outil de sauvegarde qualifié.
const tags = new Set(['nullValue','booleanValue','integerValue','doubleValue','timestampValue','stringValue','bytesValue','referenceValue','geoPointValue','arrayValue','mapValue']);
function verifyFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw Error('Champs invalides');
  for (const value of Object.values(fields)) verifyValue(value);
}
function verifyValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Valeur invalide');
  const keys = Object.keys(value);
  if (keys.length !== 1 || !tags.has(keys[0])) throw Error('Type Firestore inconnu ou ambigu');
  const [type] = keys, data = value[type];
  if (type === 'mapValue') {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Carte invalide');
    verifyFields(data.fields || {});
  }
  if (type === 'arrayValue') {
    if (!data || typeof data !== 'object' || !Array.isArray(data.values || [])) throw Error('Tableau invalide');
    for (const item of data.values || []) verifyValue(item);
  }
  if (type === 'integerValue' && (typeof data !== 'string' || !/^-?\d+$/.test(data))) throw Error('Entier invalide');
  if (['stringValue','timestampValue','bytesValue','referenceValue'].includes(type) && typeof data !== 'string') throw Error('Valeur texte invalide');
  if (type==='nullValue' && data!==null) throw Error('Null invalide');
  if (type==='booleanValue' && typeof data!=='boolean') throw Error('Booléen invalide');
  if (type==='doubleValue' && !(typeof data==='number' && Number.isFinite(data)) && !['NaN','Infinity','-Infinity'].includes(data)) throw Error('Double invalide');
  if (type==='geoPointValue' && (!data || typeof data!=='object' || (data.latitude!==undefined && typeof data.latitude!=='number') || (data.longitude!==undefined && typeof data.longitude!=='number'))) throw Error('Position invalide');
  if (type==='bytesValue' && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw Error('Bytes invalides');
}
async function pages(call, key) {
  const result = [], seen = new Set(); let token;
  do {
    const body = await call(token);
    if (!body || typeof body !== 'object' || (body[key] !== undefined && !Array.isArray(body[key]))) throw Error('Page invalide');
    result.push(...(body[key] || []));
    token = body.nextPageToken;
    if (token !== undefined && (typeof token !== 'string' || !token || seen.has(token))) throw Error('Pagination invalide');
    if (token) seen.add(token);
  } while (token);
  return result;
}
async function explore(api, root) {
  const documents = [], missing = [], collections = [], seen = new Set();
  let bytes=0;
  const maxBytes=128*1024*1024;
  async function parent(path) {
    const ids = await pages(t => api.collectionIds(path,t),'collectionIds');
    if (new Set(ids).size !== ids.length) throw Error('Collection dupliquée');
    for (const id of ids) {
      if (typeof id !== 'string' || !id || id.includes('/')) throw Error('Identifiant de collection invalide');
      const collection = `${path}/${id}`; collections.push(collection);
      const docs = await pages(t => api.documents(path,id,t),'documents');
      for (const doc of docs) {
        bytes+=Buffer.byteLength(JSON.stringify(doc));
        if(bytes>maxBytes) throw Error('Limite de mémoire de capture dépassée; archive refusée');
        if (!doc || typeof doc.name !== 'string' || !doc.name.startsWith(collection + '/') || doc.name.slice(collection.length+1).includes('/') || seen.has(doc.name)) throw Error('Document invalide ou dupliqué');
        seen.add(doc.name);
        if (!doc.createTime && !doc.updateTime && !doc.fields) missing.push(doc.name);
        else {
          if (!doc.createTime || !doc.updateTime) throw Error('Métadonnées manquantes');
          verifyFields(doc.fields || {});
          documents.push(doc);
        }
        await parent(doc.name);
      }
    }
  }
  await parent(root);
  return {collections,documents,missing};
}
module.exports = {explore,verifyFields};
