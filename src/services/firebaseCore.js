import { getApp, getApps, initializeApp } from "firebase/app";
import { getDatabase } from "firebase/database";
import { getFirestore } from "firebase/firestore";
import { getFirebaseDatabaseUrl } from "../constants/appConfig";

const databaseURL = getFirebaseDatabaseUrl();

const firebaseConfig = {
  apiKey: "AIzaSyDVT1DreZFobHhuNfOltrW1-X6R9A2mhd4",
  authDomain: "jode-1806.firebaseapp.com",
  projectId: "jode-1806",
  storageBucket: "jode-1806.firebasestorage.app",
  messagingSenderId: "252969496769",
  appId: "1:252969496769:web:e639b20a4da393fe0a6440",
  ...(databaseURL ? { databaseURL } : {}),
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const db = getFirestore(app);

let rtdb = null;
try {
  if (databaseURL) {
    rtdb = getDatabase(app, databaseURL);
  }
} catch {
  rtdb = null;
}

export { app, db, rtdb };
