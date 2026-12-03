import type { CapacitorConfig } from '@capacitor/cli';

// Native shell for Staff/Member (TSD 13). Colours follow the DSD 4.1 dark tokens (#1A1A1A canvas).
// The web bundle is built by `npm run build` into apps/web/dist; Capacitor copies it into android/ and ios/.
const config: CapacitorConfig = {
  appId: 'com.rangadegymnasium.app',
  appName: 'Rangade Gymnasium',
  webDir: 'apps/web/dist',
  backgroundColor: '#1A1A1A',
  server: {
    androidScheme: 'https',
  },
  android: {
    // Window/WebView colour behind the first paint (no white flash after the splash).
    backgroundColor: '#1A1A1A',
    allowMixedContent: false,
    captureInput: false,
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#1A1A1A',
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DARK',
      backgroundColor: '#1A1A1A',
    },
    Keyboard: {
      resize: 'native',
      style: 'DARK',
    },
    SplashScreen: {
      // Hidden by the app once auth bootstrap finishes and the WebView has painted (app/native-shell.ts).
      // launchAutoHide is the safety net so the splash can never hang if the JS bundle fails to boot.
      // Android 12+ splash look (background + icon) lives in android/.../values/styles.xml (Theme.SplashScreen).
      launchAutoHide: true,
      launchShowDuration: 3000,
      launchFadeOutDuration: 200,
      backgroundColor: '#1A1A1A',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
      splashFullScreen: false,
      splashImmersive: false,
    },
  },
};

export default config;
