// Made-up people and history for the local preview. Emulators only.
import admin from 'firebase-admin';

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
admin.initializeApp({ projectId: 'demo-motus' });
const auth = admin.auth();
const db = admin.firestore();

const THERAPIST = 'therapist@demo.test';
const daysAgo = (n, hour = 9) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, 15, 0, 0);
  return d.toISOString();
};

async function person(email, name, role, extra = {}) {
  await auth.createUser({ email, password: 'Demo1234!', emailVerified: true });
  await db.doc(`users/${email}`).set({
    name, role, language: 'en', consentGiven: true,
    consentTimestamp: admin.firestore.FieldValue.serverTimestamp(),
    nppAcknowledgedAt: new Date().toISOString(), nppVersionAccepted: '2026-06-21',
    ...extra,
  });
}

const exercise = (id, exerciseType, reps, sets, perDay, restSeconds, notes = '') =>
  ({ id, exerciseType, reps, sets, perWeek: 7, perDay, restSeconds, notes, assignedBy: THERAPIST });

const PATIENTS = [
  { email: 'marcus@demo.test', name: 'Marcus Hale',
    items: [exercise('m1', 'quad_set', 10, 3, 1, 30, 'Hold each one for five seconds.'),
            exercise('m2', 'heel_slide', 10, 2, 1, 30)],
    // [days ago, item, pain for each set]
    sessions: [[12, 0, [6, 6, 7]], [10, 0, [6, 5, 6]], [9, 1, [5, 6]], [7, 0, [5, 5, 5]], [5, 0, [4, 5, 5]],
               [4, 1, [4, 4]], [2, 0, [4, 4, 5]], [1, 0, [8, 8, 9]]] },
  { email: 'elena@demo.test', name: 'Elena Ruiz',
    items: [exercise('e1', 'shoulder_flexion', 10, 2, 2, 45), exercise('e2', 'wall_slide', 10, 2, 1, 30)],
    sessions: [[8, 0, [4, 4]], [6, 0, [3, 4]], [5, 1, [3, 3]], [3, 0, [3, 2]], [2, 1, [2, 3]], [1, 0, [2, 2]]] },
  { email: 'sam@demo.test', name: 'Sam Whitfield',
    items: [exercise('s1', 'ankle_pumps', 15, 2, 1, 20)],
    sessions: [[11, 0, [3, 3]], [9, 0, [3, 2]]] },
];

await person(THERAPIST, 'Jordan Lee', 'therapist');
await db.doc(`connections/${THERAPIST}`).set({ patients: PATIENTS.map(p => p.email) });
await db.doc(`therapistLibrary/${THERAPIST}`).set({ customExercises: [], hiddenIds: [], editedBuiltIns: [] });

for (const p of PATIENTS) {
  await person(p.email, p.name, 'patient', { therapistEmail: THERAPIST });
  await db.doc(`protocols/${p.email}`).set({ items: p.items, demoWatched: [] });
  for (const [ago, i, pains] of p.sessions) {
    const item = p.items[i];
    await db.collection('sessions').add({
      patientEmail: p.email, therapistEmail: THERAPIST, date: daysAgo(ago),
      exerciseType: item.exerciseType, protocolId: item.id,
      reps: item.reps * pains.length, pain: Math.round(pains.reduce((a, b) => a + b, 0) / pains.length),
      setData: pains.map(pain => ({ reps: item.reps, pain, notes: '', videoStoragePath: null })),
    });
  }
}

const messages = [
  [THERAPIST, 'marcus@demo.test', 'Hi Marcus, how did the first week go?', 6, true],
  ['marcus@demo.test', THERAPIST, 'Better than I expected. The heel slides are still stiff in the morning.', 6, true],
  [THERAPIST, 'marcus@demo.test', 'That is common early on. Try them after a warm shower.', 5, true],
  ['marcus@demo.test', THERAPIST, 'Knee hurt more than usual yesterday.', 0, false],
  [THERAPIST, 'elena@demo.test', 'Nice steady week, Elena.', 2, false],
];
for (const [i, [from, to, text, ago, read]] of messages.entries()) {
  const participants = [from, to];
  await db.collection('messages').add({
    from, to, participants, threadId: [from, to].sort().join(':'), text, read, timestamp: daysAgo(ago, ago ? 8 + i : 0),
  });
}

// Someone waiting for approval, and an unused invite code.
await person('priya@demo.test', 'Priya Nair', 'patient');
await db.doc('connectionRequests/priya@demo.test').set({
  patientEmail: 'priya@demo.test', patientName: 'Priya Nair', therapistEmail: THERAPIST,
  status: 'pending', requestedAt: new Date().toISOString(),
});
await db.doc('patientInvites/MOTUS7').set({
  therapistEmail: THERAPIST, status: 'open', claimedBy: null, createdAt: new Date().toISOString(),
});

console.log('Made-up patients are in.');
process.exit(0);
