import type { Dictionary } from '../../types';

export const update: Dictionary['update'] = {
  appVersion: 'ॲप व्हर्जन',
  build: 'बिल्ड',
  checkForUpdates: 'अपडेट तपासा',
  checking: 'तपासत आहे…',
  checkingForUpdates: 'अपडेट तपासत आहे…',
  upToDate: 'तुमच्याकडे सर्वात नवीन व्हर्जन आहे ({version})',
  versionAvailable: 'व्हर्जन {version} उपलब्ध आहे',
  newerAvailable: 'नवीन व्हर्जन उपलब्ध आहे',
  pending: 'व्हर्जन {version} प्रकाशित होत आहे. काही मिनिटांनी पुन्हा तपासा.',
  error: 'अपडेट तपासता आले नाहीत. इंटरनेट तपासा आणि पुन्हा प्रयत्न करा.',
  download: 'अपडेट डाउनलोड करा',
  reload: 'अपडेटसाठी रीलोड करा',
  updating: 'अपडेट होत आहे…',
  updateNow: 'आता अपडेट करा',
  requiredTitle: 'अपडेट आवश्यक आहे',
  requiredAndroid:
    'Rangade Gymnasium ॲपचे नवीन व्हर्जन ({version}) आले आहे. ॲप वापरत राहण्यासाठी ते डाउनलोड करून इंस्टॉल करा. तुमची मेंबरशिप आणि पेमेंट सुरक्षित आहेत — ती जिमकडे सेव्ह आहेत, या फोनवर नाहीत.',
  requiredWeb: 'Rangade Gymnasium चे नवीन व्हर्जन आले आहे. ॲप वापरत राहण्यासाठी आता अपडेट करा — फक्त एक क्षण लागेल.',
  installed: 'इंस्टॉल केलेले व्हर्जन {version}.',
  steps: {
    label: 'अपडेट कसे इंस्टॉल करायचे',
    download: '{button} वर टॅप करा. तुमचा ब्राउझर {file} डाउनलोड करेल.',
    open: 'डाउनलोड झालेली फाइल उघडा (नोटिफिकेशनमधून किंवा Downloads फोल्डरमधून) आणि {button} वर टॅप करा.',
    openButton: 'अपडेट करा (Update)',
    unknownApps: 'Android ने थांबवल्यास, तुमच्या ब्राउझरसाठी {setting} सुरू करा, मग परत येऊन पुन्हा प्रयत्न करा.',
    unknownAppsSetting: 'अनोळखी ॲप्स इंस्टॉल करा (Install unknown apps)',
    playProtect: 'Play Protect ने इशारा दिल्यास {button} वर टॅप करा.',
    playProtectButton: 'More details → Install anyway',
  },
};
