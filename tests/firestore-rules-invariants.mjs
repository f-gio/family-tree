import assert from "node:assert/strict";

/* Contrat de sécurité durable des règles. Les snapshots v16/v17/v18 restent
   historiques; on vérifie ici les invariants utiles sans figer tout le fichier. */
export function assertFirestoreRulesSafety(rules) {
  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /function signedIn\(\)\s*\{\s*return request\.auth != null;/);
  assert.match(rules, /function isApproved\(\)/);
  assert.match(rules, /function isAdmin\(\)/);
  assert.match(rules, /function validUpdatedBy\(\)/, "validUpdatedBy reste disponible pour les collections qui l'utilisent");
  assert.doesNotMatch(rules, /function validProcedure(?:Action)?\(\)/, "validateurs Démarches retirés");
  assert.doesNotMatch(rules, /match\s+\/procedures(?:\/|\s|\{)/, "aucun match Démarches ne subsiste");
  assert.doesNotMatch(rules, /match\s+\/actions\/\{actionId\}/, "aucun match actions générique ne subsiste");
  const familyValidationStart = rules.indexOf("function validFamily()");
  const chunkValidationStart = rules.indexOf("function validChunk()");
  const familyValidation = rules.slice(familyValidationStart, chunkValidationStart);
  assert.ok(familyValidationStart >= 0 && chunkValidationStart > familyValidationStart, "validation de famille présente");
  assert.match(familyValidation, /partnerIds\.size\(\) <= 2/);
  assert.match(familyValidation, /parentChildLinks/);
  const userValidationStart = rules.indexOf("function validUser()");
  const otherValidation = rules.slice(chunkValidationStart, userValidationStart);
  assert.match(otherValidation, /data\.size\(\) <= 700 \* 1024/);
  const treeValidationStart = rules.indexOf("function validTree(treeId)");
  assert.ok(treeValidationStart >= 0, "validation d'arbre présente");
  const treeValidation = rules.slice(treeValidationStart, userValidationStart);
  assert.match(treeValidation, /treeId != 'main'/, "aucun document trees/main");
  assert.match(treeValidation, /hasOnly\(\['name', 'description', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'lifecycleState', 'deletionToken', 'deletionStartedAt', 'deletionStartedBy'\]\)/);

  const settingsStart = rules.indexOf("match /settings/access {");
  const usersStart = rules.indexOf("match /users/{userId}");
  const peopleStart = rules.indexOf("match /people/{personId}");
  const treesStart = rules.indexOf("match /trees/{treeId}");
  const familiesStart = rules.indexOf("match /families/{familyId}");
  const documentsStart = rules.indexOf("match /documents/{documentId}");
  const chunksStart = rules.indexOf("match /documentChunks/{chunkId}");
  const filePreparationsStart = rules.indexOf("match /personFilePreparations/{documentId}");
  const tasksStart = rules.indexOf("match /tasks/{taskId}");
  const catchAllStart = rules.indexOf("match /{document=**}");
  const orderedBlocks = [settingsStart, usersStart, peopleStart, treesStart, familiesStart, documentsStart, chunksStart, filePreparationsStart, tasksStart, catchAllStart];
  for (const [name, index] of Object.entries({ settingsStart, usersStart, peopleStart, treesStart, familiesStart, documentsStart, chunksStart, filePreparationsStart, tasksStart, catchAllStart })) {
    assert.ok(index >= 0, `Bloc Firestore manquant : ${name}`);
  }
  assert.deepEqual(orderedBlocks, [...orderedBlocks].sort((a, b) => a - b), "blocs des collections conservés dans l'ordre attendu");
  assert.equal((rules.match(/^\s*match\s+\/[^\n]*=\*\*[^\n]*$/gm) || []).length, 1, "le catch-all de refus reste le seul match récursif");

  const settings = rules.slice(settingsStart, usersStart);
  assert.match(settings, /allow update, delete: if false;/, "settings/access reste immuable après bootstrap");

  const users = rules.slice(usersStart, peopleStart);
  assert.match(users, /allow get: if signedIn\(\)/);
  assert.match(users, /allow list: if isAdmin\(\) \|\| \(isApproved\(\) && resource\.data\.status == 'approved'\);/);
  assert.match(users, /allow create: if signedIn\(\).*validUser\(\)/s);
  assert.match(users, /allow update: if validUser\(\)/);
  assert.match(users, /affectedKeys\(\)\.hasOnly\(\['displayName', 'photo', 'updatedAt'\]\)/, "auto-modification utilisateur limitée");
  assert.match(users, /allow delete: if false;/, "profils utilisateurs non supprimables");

  const people = rules.slice(peopleStart, treesStart);
  assert.match(people, /allow read: if isApproved\(\);/);
  assert.doesNotMatch(people, /allow [^;]*delete/, "la suppression physique des personnes reste interdite");
  assert.match(people, /allow create: if maintenanceUnlocked\(\).*isApproved\(\).*validPerson\(\).*validUpdatedBy\(\)/s);
  assert.match(people, /allow update: if maintenanceUnlocked\(\).*isApproved\(\).*validPerson\(\).*validUpdatedBy\(\)/s);
  assert.match(people, /validPersonTreeReference\(\)/, "les références treeId sont contrôlées");
  assert.match(people, /hasAny\(\['treeId', 'treeAssignmentState'\]\)[\s\S]*isAdmin\(\) && validActivePersonTreeReference\(\)/, "toute transition d'appartenance est admin-only et cible un arbre actif");
  assert.match(rules, /function hasUnassignedMarker\(\)[\s\S]*?treeAssignmentState == 'unassigned'[\s\S]*?treeId == ''/, "la désaffectation exige le marqueur et l'ID vide");
  assert.ok(rules.includes("function hasNoUnassignedMarker()"), "helper de compatibilité historique présent");
  assert.ok(rules.includes("!('treeAssignmentState' in request.resource.data)"), "la compatibilité historique vérifie l'absence de marqueur");
  const createAssignmentStart = rules.indexOf("function validPersonTreeAssignmentOnCreate()");
  const createAssignmentEnd = rules.indexOf("function validTree(treeId)");
  const createAssignment = rules.slice(createAssignmentStart, createAssignmentEnd);
  assert.match(createAssignment, /isApproved\(\)/, "un membre approuvé peut créer dans un arbre secondaire");
  assert.match(createAssignment, /activeTreeAfter\([\s\S]*treeId/,
    "la création secondaire exige un arbre cible actif");
  assert.match(createAssignment, /request\.resource\.data\.treeId == null/,
    "treeId null reste rétrocompatible");
  assert.match(createAssignment, /hasUnassignedMarker\(\)[\s\S]*?isApproved\(\)/,
    "un membre approuvé conserve le droit de créer sans arbre");
  assert.match(rules.slice(0, createAssignmentStart), /request\.resource\.data\.treeId == null/,
    "les mises à jour gardent valides les fiches historiques avec treeId null");
  assert.doesNotMatch(createAssignment, /isAdmin\(\)/,
    "la création secondaire n'est pas réservée aux administrateurs");

  const families = rules.slice(familiesStart, documentsStart);
  assert.match(families, /allow read: if isApproved\(\);/);
  assert.doesNotMatch(families, /allow [^;]*delete/, "la suppression physique des foyers reste interdite");
  assert.match(families, /allow create: if maintenanceUnlocked\(\) && isApproved\(\) && validFamily\(\)/);
  assert.match(families, /allow update: if maintenanceUnlocked\(\) && isApproved\(\) && validFamily\(\)/);

  const documents = rules.slice(documentsStart, chunksStart);
  assert.match(documents, /allow read: if isApproved\(\);/);
  assert.match(documents,
    /allow create: if maintenanceUnlocked\(\) && isApproved\(\)[\r\n\s]*&& !exists\(\/*databases\/\$\(database\)\/documents\/personFilePreparations\/\$\(documentId\)\);/,
    "un document réservé à une préparation de fichier ne peut être publié directement par un ancien client");
  assert.doesNotMatch(documents, /allow [^;]*delete/, "la suppression physique des documents reste interdite");
  const chunks = rules.slice(chunksStart, filePreparationsStart);
  assert.match(chunks, /allow create: if maintenanceUnlocked\(\) && isApproved\(\) && validChunk\(\)/);
  assert.doesNotMatch(chunks, /allow [^;]*update/, "les fragments documentaires existants restent immuables");
  assert.doesNotMatch(chunks, /allow [^;]*delete/, "la suppression isolée des fragments reste interdite");
  const filePreparations = rules.slice(filePreparationsStart, tasksStart);
  assert.match(filePreparations, /allow read: if isApproved\(\) && resource\.data\.ownerUid == request\.auth\.uid;/,
    "une préparation binaire non publiée reste visible à son seul propriétaire");
  assert.match(filePreparations, /allow create, update, delete: if false;/,
    "le manifeste binaire est modifiable uniquement par le protocole serveur");

  const trees = rules.slice(treesStart, familiesStart);
  assert.match(trees, /allow read: if isApproved\(\);/);
  assert.match(trees, /allow create: if maintenanceUnlocked\(\) && isAdmin\(\) && validNewTree\(treeId\)/);
  assert.match(trees, /validTreeDeletionLock\(treeId\)/);
  assert.match(trees, /validTreeDeletionRecovery\(treeId\)/);
  assert.match(trees, /allow delete: if maintenanceUnlocked\(\) && isAdmin\(\) && treeId != 'main'/);
  assert.match(trees, /resource\.data\.lifecycleState == 'deleting'/);
  assert.match(rules, /function activeTreeAfter\(treeId\)[\s\S]*?lifecycleState == 'active'/,
    "les nouvelles destinations secondaires doivent rester actives");

  assert.match(rules.slice(catchAllStart), /allow read, write: if false;/, "le catch-all continue de refuser l'accès");
}
