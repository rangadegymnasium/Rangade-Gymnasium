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
      resizeOnFullScreen: true,
    },
    SplashScreen: {
      // Hidden by the app once auth bootstrap finishes (see app/native-shell.ts); auto-hide is a safety net.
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
