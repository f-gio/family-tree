'use strict';
// JSON n'a pas de type distinct pour -0; l'écriture standard JS l'efface.
// Conserver le signe dans la représentation numérique JSON, sans convertir
// le type Firestore en chaîne.
function stringify(value) {
  if(typeof value==='number') {
    if(!Number.isFinite(value)) throw Error('Nombre JSON non fini');
    return Object.is(value,-0)?'-0':JSON.stringify(value);
  }
  if(value===null||typeof value==='string'||typeof value==='boolean') return JSON.stringify(value);
  if(Array.isArray(value)) return '['+value.map(stringify).join(',')+']';
  if(typeof value==='object') return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stringify(value[k])).join(',')+'}';
  throw Error('Valeur JSON non prise en charge');
}
module.exports={stringify};
