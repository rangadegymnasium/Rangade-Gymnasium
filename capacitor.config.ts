import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.rangadegymnasium.app',
  appName: 'Rangade Gymnasium',
  webDir: 'apps/web/dist',
  server: { androidScheme: 'https' },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DARK',
      backgroundColor: '#101317',
    },
    Keyboard: {
      resize: 'native',
      style: 'DARK',
      resizeOnFullScreen: true,
    },
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#101317',
      showSpinner: false,
    },
  },
};

export default config;
