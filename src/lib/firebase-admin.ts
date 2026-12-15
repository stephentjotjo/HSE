import { getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const adminApp: App =
  getApps()[0] ??
  initializeApp({
    projectId: firebaseConfig.projectId,
  });

export const adminAuth = getAuth(adminApp);
