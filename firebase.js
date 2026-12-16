
import { initializeApp, getApp, getApps } from "firebase/app";
import {
    initializeAuth,
    getReactNativePersistence,
} from "firebase/auth";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
    apiKey: "AIzaSyDVT1DreZFobHhuNfOltrW1-X6R9A2mhd4",
    authDomain: "jode-1806.firebaseapp.com",
    projectId: "jode-1806",
    storageBucket: "jode-1806.firebasestorage.app",
    messagingSenderId: "252969496769",
    appId: "1:252969496769:web:e639b20a4da393fe0a6440",
};

const app = getApps().length === 0
    ? initializeApp(firebaseConfig)
    : getApp();

const auth = initializeAuth(app, {
    persistence: getReactNativePersistence(AsyncStorage),
});

const db = getFirestore(app);

export { app, auth, db };
