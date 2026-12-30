import { getAuth } from "firebase/auth";
import { app, db, rtdb } from "./src/services/firebaseCore";

const auth = getAuth(app);

export { app, auth, db, rtdb };
