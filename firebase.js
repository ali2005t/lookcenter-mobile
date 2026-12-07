import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// إعداد الويب الخاص بموقع الموبايل؛ مستقل عن إعداد نسخة سطح المكتب.
export const firebaseConfig = {
  apiKey: 'AIzaSyAldgx5juYpkFx-KUpDBi0IYRAKra0jjRU',
  authDomain: 'eduction-center-8585c.firebaseapp.com',
  projectId: 'eduction-center-8585c',
  storageBucket: 'eduction-center-8585c.firebasestorage.app',
  messagingSenderId: '698707209700',
  appId: '1:698707209700:web:b78592b2117cd102072bf1',
  measurementId: 'G-ZQRJTSEV5G'
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
