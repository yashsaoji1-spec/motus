// Firestore security-rules tests (run against the emulator).
//   npm run test:rules
// Focused on the consent gate + audit-log integrity rules, plus a few core
// authorization invariants. Uses @firebase/rules-unit-testing.

import { readFileSync } from 'fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  setDoc, doc, addDoc, collection, getDoc, getDocs, deleteDoc, query, where,
  updateDoc, arrayUnion, arrayRemove, deleteField,
} from 'firebase/firestore';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';

let testEnv;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'motus-rules-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8181,
    },
  });
});

afterAll(async () => { await testEnv.cleanup(); });
beforeEach(async () => { await testEnv.clearFirestore(); });

// Authenticated client whose token carries the email the rules key off of.
function as(uid, email) {
  return testEnv.authenticatedContext(uid, { email }).firestore();
}

// Seed a doc bypassing rules (for fixtures the rules then evaluate against).
async function seed(path, id, data) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path, id), data);
  });
}

describe('sessions create — consent gate', () => {
  it('allows a consented patient to create their own session', async () => {
    await seed('users', 'pat@x.com', { role: 'patient', consentGiven: true });
    const db = as('uid-pat', 'pat@x.com');
    await assertSucceeds(addDoc(collection(db, 'sessions'), {
      patientEmail: 'pat@x.com', pain: 3, date: '2026-06-22',
    }));
  });

  it('blocks a patient who has not consented', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' }); // no consentGiven
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(addDoc(collection(db, 'sessions'), {
      patientEmail: 'pat@x.com', pain: 3, date: '2026-06-22',
    }));
  });

  it('blocks a patient creating a session for someone else', async () => {
    await seed('users', 'pat@x.com', { role: 'patient', consentGiven: true });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(addDoc(collection(db, 'sessions'), {
      patientEmail: 'victim@x.com', pain: 3, date: '2026-06-22',
    }));
  });
});

describe('auditLog — append-only, no forgery', () => {
  it('allows a create with the caller\'s own actorId', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    const db = as('uid-pat', 'pat@x.com');
    await assertSucceeds(addDoc(collection(db, 'auditLog'), {
      actorId: 'uid-pat', action: 'login', resourceId: 'u_abc123',
    }));
  });

  it('blocks a create that forges another actorId', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(addDoc(collection(db, 'auditLog'), {
      actorId: 'uid-someone-else', action: 'login', resourceId: 'u_abc123',
    }));
  });

  it('blocks reading the audit log from a client', async () => {
    await seed('auditLog', 'entry1', { actorId: 'uid-pat', action: 'login' });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(getDoc(doc(db, 'auditLog', 'entry1')));
  });
});

describe('users — no self-promotion', () => {
  it('allows a patient to update their own doc keeping role', async () => {
    await seed('users', 'pat@x.com', { role: 'patient', name: 'Old' });
    const db = as('uid-pat', 'pat@x.com');
    await assertSucceeds(setDoc(doc(db, 'users', 'pat@x.com'), {
      role: 'patient', name: 'New',
    }));
  });

  it('blocks a patient escalating their own role to therapist', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(setDoc(doc(db, 'users', 'pat@x.com'), { role: 'therapist' }));
  });

  it('blocks a patient from reading another patient\'s doc', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('users', 'other@x.com', { role: 'patient' });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(getDoc(doc(db, 'users', 'other@x.com')));
  });
});

// Prescriptions are deleted when a connection ends so that one therapist's plan
// never shows up in the next therapist's panel (confirmed happening 2026-08-30).
// When the patient is the one disconnecting, no connected therapist is left to
// do that cleanup — hence a narrow self-delete. It must stay narrow.
describe('protocols — self-delete on disconnect', () => {
  it('lets a patient delete their own protocol doc', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('protocols', 'pat@x.com', { items: [{ exerciseType: 'squat' }] });
    const db = as('uid-pat', 'pat@x.com');
    await assertSucceeds(deleteDoc(doc(db, 'protocols', 'pat@x.com')));
  });

  it('does NOT let a patient delete someone else\'s protocol doc', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('users', 'other@x.com', { role: 'patient' });
    await seed('protocols', 'other@x.com', { items: [{ exerciseType: 'squat' }] });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(deleteDoc(doc(db, 'protocols', 'other@x.com')));
  });

  it('still does NOT let a patient write their own prescriptions', async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    const db = as('uid-pat', 'pat@x.com');
    await assertFails(setDoc(doc(db, 'protocols', 'pat@x.com'), {
      items: [{ exerciseType: 'squat', sets: 99 }],
    }));
  });
});

// Notes follow the therapist who wrote them, not the patient. Before, a patient's
// next therapist opened the previous one's private notes.
describe('clinicalNotes — private to their author', () => {
  const note = (therapistEmail) => ({
    html: 'note', therapistEmail, updatedBy: therapistEmail, patientEmail: 'pat@x.com',
  });
  beforeEach(async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('users', 'old@x.com', { role: 'therapist' });
    await seed('users', 'new@x.com', { role: 'therapist' });
    await seed('connections', 'old@x.com', { patients: [] });
    await seed('connections', 'new@x.com', { patients: ['pat@x.com'] });
  });

  it('lets a connected therapist write, read and delete their own note', async () => {
    const ref = doc(as('n', 'new@x.com'), 'clinicalNotes', 'new@x.com:pat@x.com');
    await assertSucceeds(getDoc(ref)); // none yet
    await assertSucceeds(setDoc(ref, note('new@x.com')));
    await assertSucceeds(setDoc(ref, note('new@x.com')));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(deleteDoc(ref));
  });

  it('hides the previous therapist\'s note from the next one', async () => {
    await seed('clinicalNotes', 'old@x.com:pat@x.com', note('old@x.com'));
    const ref = doc(as('n', 'new@x.com'), 'clinicalNotes', 'old@x.com:pat@x.com');
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, note('new@x.com')));
    await assertFails(deleteDoc(ref));
    await assertFails(getDocs(query(collection(as('n', 'new@x.com'), 'clinicalNotes'),
      where('patientEmail', '==', 'pat@x.com'))));
  });

  it('closes a note to its author once disconnected', async () => {
    await seed('clinicalNotes', 'old@x.com:pat@x.com', note('old@x.com'));
    const ref = doc(as('o', 'old@x.com'), 'clinicalNotes', 'old@x.com:pat@x.com');
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, note('old@x.com')));
  });

  it('opens an older note, stored under the patient alone, only to its author', async () => {
    await seed('clinicalNotes', 'pat@x.com', { html: 'x', updatedBy: 'old@x.com' });
    const ref = doc(as('n', 'new@x.com'), 'clinicalNotes', 'pat@x.com');
    await assertFails(getDoc(ref));
    await assertFails(deleteDoc(ref));
    await seed('clinicalNotes', 'pat@x.com', { html: 'x', updatedBy: 'new@x.com' });
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(deleteDoc(ref));
  });

  it('never lets the patient read a note about them', async () => {
    await seed('clinicalNotes', 'new@x.com:pat@x.com', note('new@x.com'));
    await assertFails(getDoc(doc(as('p', 'pat@x.com'), 'clinicalNotes', 'new@x.com:pat@x.com')));
  });
});

describe('customExercises — private to their creator', () => {
  beforeEach(async () => {
    await seed('users', 'a@x.com', { role: 'therapist' });
    await seed('users', 'b@x.com', { role: 'therapist' });
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('customExercises', 'ex1', { id: 'custom_1', name: 'Stretch for J.', createdBy: 'a@x.com' });
  });
  const mine = (uid, email) => getDocs(query(
    collection(as(uid, email), 'customExercises'), where('createdBy', '==', 'a@x.com')));

  it('lets the creator list their own', async () => { await assertSucceeds(mine('a', 'a@x.com')); });
  it('blocks another therapist and a patient', async () => {
    await assertFails(mine('b', 'b@x.com'));
    await assertFails(getDoc(doc(as('b', 'b@x.com'), 'customExercises', 'ex1')));
    await assertFails(mine('p', 'pat@x.com'));
  });
  it('blocks listing everyone\'s', async () => {
    await assertFails(getDocs(collection(as('a', 'a@x.com'), 'customExercises')));
  });
});

// Being on a therapist's list is what opens a patient's records, so the list can
// only grow through a request the patient filed.
describe('connections — only patients who asked can be added', () => {
  const list = (email) => doc(as(email, email), 'connections', 'ther@x.com');
  const add = (email, patient) =>
    setDoc(list(email), { patients: arrayUnion(patient) }, { merge: true });
  const request = (therapistEmail) => seed('connectionRequests', 'pat@x.com', {
    patientEmail: 'pat@x.com', therapistEmail, status: 'pending',
  });
  beforeEach(async () => {
    await seed('users', 'ther@x.com', { role: 'therapist' });
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('users', 'other@x.com', { role: 'patient', therapistEmail: 'ther@x.com' });
    await seed('sessions', 's1', { patientEmail: 'pat@x.com', pain: 5 });
  });

  it('blocks adding a patient who never asked, with or without an existing list', async () => {
    await assertFails(add('ther@x.com', 'pat@x.com'));
    await seed('connections', 'ther@x.com', { patients: ['other@x.com'] });
    await assertFails(add('ther@x.com', 'pat@x.com'));
    await assertFails(setDoc(list('ther@x.com'), { patients: ['pat@x.com'] }));
    await assertFails(setDoc(list('ther@x.com'), { patients: ['pat@x.com', 'other@x.com'] }));
    await assertFails(getDoc(doc(as('t', 'ther@x.com'), 'sessions', 's1')));
  });

  it('blocks a patient whose request went to another therapist', async () => {
    await request('someone@x.com');
    await assertFails(updateDoc(doc(as('t', 'ther@x.com'), 'users', 'pat@x.com'), { therapistEmail: 'ther@x.com' }));
    await assertFails(add('ther@x.com', 'pat@x.com'));
  });

  // Same writes, same order, as approvePatientRequest() in code/app.js.
  it.each([[null], [['other@x.com']]])('lets the therapist approve a request (list before: %s)', async (before) => {
    if (before) await seed('connections', 'ther@x.com', { patients: before });
    await request('ther@x.com');
    const db = as('t', 'ther@x.com');
    await assertSucceeds(updateDoc(doc(db, 'users', 'pat@x.com'), { therapistEmail: 'ther@x.com' }));
    await assertSucceeds(add('ther@x.com', 'pat@x.com'));
    await assertSucceeds(updateDoc(doc(db, 'connectionRequests', 'pat@x.com'), { status: 'approved' }));
    await assertSucceeds(getDoc(doc(db, 'sessions', 's1')));
    await assertSucceeds(add('ther@x.com', 'pat@x.com')); // approving twice is harmless
  });

  it('lets the therapist remove a patient, but not take them back without a new request', async () => {
    await seed('users', 'pat@x.com', { role: 'patient', therapistEmail: 'ther@x.com' });
    await seed('connections', 'ther@x.com', { patients: ['pat@x.com', 'other@x.com'] });
    await seed('connectionRequests', 'pat@x.com', {
      patientEmail: 'pat@x.com', therapistEmail: 'ther@x.com', status: 'approved',
    });
    const db = as('t', 'ther@x.com');
    await assertSucceeds(updateDoc(doc(db, 'users', 'pat@x.com'), { therapistEmail: deleteField() }));
    await assertSucceeds(updateDoc(list('ther@x.com'), { patients: arrayRemove('pat@x.com') }));
    await assertFails(add('ther@x.com', 'pat@x.com'));
  });

  it('hides the list from patients on it, who can still leave', async () => {
    await seed('connections', 'ther@x.com', { patients: ['pat@x.com', 'other@x.com'] });
    await assertFails(getDoc(list('pat@x.com')));
    await assertFails(updateDoc(list('pat@x.com'), { patients: arrayRemove('other@x.com') }));
    await assertSucceeds(updateDoc(list('pat@x.com'), { patients: arrayRemove('pat@x.com') }));
  });
});

describe('messages — sender cannot be faked', () => {
  beforeEach(async () => {
    await seed('users', 'pat@x.com', { role: 'patient', therapistEmail: 'ther@x.com' });
    await seed('users', 'ther@x.com', { role: 'therapist' });
    await seed('users', 'stranger@x.com', { role: 'therapist' });
    await seed('connections', 'ther@x.com', { patients: ['pat@x.com'] });
  });
  const send = (email, msg) => addDoc(collection(as(email, email), 'messages'), {
    text: 'hi', read: false, threadId: 'pat@x.com:ther@x.com',
    from: 'pat@x.com', to: 'ther@x.com', participants: ['pat@x.com', 'ther@x.com'], ...msg,
  });
  it('lets each person send as themselves', async () => {
    await assertSucceeds(send('pat@x.com', {}));
    await assertSucceeds(send('ther@x.com', {
      from: 'ther@x.com', to: 'pat@x.com', participants: ['ther@x.com', 'pat@x.com'],
    }));
  });
  it('blocks sending as the other person', async () => {
    await assertFails(send('pat@x.com', { from: 'ther@x.com', to: 'pat@x.com' }));
  });
  it('blocks messaging someone you are not connected to', async () => {
    await assertFails(send('pat@x.com', {
      to: 'stranger@x.com', participants: ['pat@x.com', 'stranger@x.com'], threadId: 'pat@x.com:stranger@x.com',
    }));
    await assertFails(send('stranger@x.com', {
      from: 'stranger@x.com', to: 'pat@x.com', participants: ['pat@x.com', 'stranger@x.com'],
      threadId: 'pat@x.com:stranger@x.com',
    }));
  });
  it('blocks getting around an archived conversation with a different or missing threadId', async () => {
    await seed('messageThreads', 'pat@x.com:ther@x.com', { archived: true, participants: ['pat@x.com', 'ther@x.com'] });
    await assertFails(send('pat@x.com', {}));
    await assertFails(send('pat@x.com', { threadId: 'ther@x.com:pat@x.com' }));
    await assertFails(addDoc(collection(as('p', 'pat@x.com'), 'messages'), {
      from: 'pat@x.com', to: 'ther@x.com', participants: ['pat@x.com', 'ther@x.com'], text: 'hi', read: false,
    }));
  });
  it('blocks slipping a message into a conversation it is not part of', async () => {
    await assertFails(send('pat@x.com', { participants: ['pat@x.com', 'someone@x.com'] }));
    await assertFails(send('pat@x.com', { participants: ['pat@x.com', 'ther@x.com', 'someone@x.com'] }));
    await assertFails(send('pat@x.com', { to: 'pat@x.com', participants: ['pat@x.com', 'ther@x.com'] }));
  });
});

describe('messageThreads — only your own', () => {
  const thread = (email, id, participants) =>
    setDoc(doc(as(email, email), 'messageThreads', id), { archived: true, participants });
  it('lets either person archive and reopen their conversation', async () => {
    await assertSucceeds(thread('pat@x.com', 'pat@x.com:ther@x.com', ['pat@x.com', 'ther@x.com']));
    await assertSucceeds(updateDoc(doc(as('t', 'ther@x.com'), 'messageThreads', 'pat@x.com:ther@x.com'), { archived: false }));
  });
  it('blocks archiving a conversation between two other people', async () => {
    await assertFails(thread('bad@x.com', 'pat@x.com:ther@x.com', ['pat@x.com', 'ther@x.com']));
    await assertFails(thread('bad@x.com', 'pat@x.com:ther@x.com', ['bad@x.com', 'ther@x.com']));
    await assertFails(thread('bad@x.com', 'pat@x.com:ther@x.com', ['pat@x.com', 'ther@x.com', 'bad@x.com']));
  });
});

describe('users — no harvesting, no self-attaching', () => {
  beforeEach(async () => {
    await seed('users', 'pat@x.com', { role: 'patient' });
    await seed('users', 'ther@x.com', { role: 'therapist', name: 'T' });
  });
  it('lets a patient open the therapist their code names, but not list therapists', async () => {
    const db = as('p', 'pat@x.com');
    await assertSucceeds(getDoc(doc(db, 'users', 'ther@x.com')));
    await assertFails(getDocs(query(collection(db, 'users'), where('role', '==', 'therapist'))));
  });
  it('blocks signing up already attached to a therapist', async () => {
    const ref = doc(as('n', 'new@x.com'), 'users', 'new@x.com');
    await assertFails(setDoc(ref, { role: 'patient', therapistEmail: 'ther@x.com' }));
    await assertSucceeds(setDoc(ref, { role: 'patient', name: 'New', language: 'en' }));
  });
});

describe('clinics — the feature is gone', () => {
  it('leaves nothing readable or writable, even for an owner or an admin', async () => {
    await seed('users', 'own@x.com', { role: 'therapist' });
    await seed('users', 'adm@x.com', { role: 'admin' });
    await seed('clinics', 'c1', { ownerEmail: 'own@x.com', therapists: ['own@x.com'], name: 'C' });
    await seed('clinicInvites', 'i1', { inviteeEmail: 'own@x.com', status: 'pending' });
    await seed('clinicLibrary', 'c1', { sharedExercises: [] });
    for (const [uid, email] of [['o', 'own@x.com'], ['a', 'adm@x.com']]) {
      for (const [col, id] of [['clinics', 'c1'], ['clinicInvites', 'i1'], ['clinicLibrary', 'c1']]) {
        await assertFails(getDoc(doc(as(uid, email), col, id)));
        await assertFails(setDoc(doc(as(uid, email), col, 'new'), { ownerEmail: email, therapists: [email] }));
      }
    }
  });
});
