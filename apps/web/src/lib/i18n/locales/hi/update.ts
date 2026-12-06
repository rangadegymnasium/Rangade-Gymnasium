import type { Dictionary } from '../../types';

export const update: Dictionary['update'] = {
  appVersion: 'ऐप वर्ज़न',
  build: 'बिल्ड',
  checkForUpdates: 'अपडेट देखें',
  checking: 'देख रहे हैं…',
  checkingForUpdates: 'अपडेट देख रहे हैं…',
  upToDate: 'आपके पास सबसे नया वर्ज़न है ({version})',
  versionAvailable: 'वर्ज़न {version} उपलब्ध है',
  newerAvailable: 'नया वर्ज़न उपलब्ध है',
  pending: 'वर्ज़न {version} जारी हो रहा है। कुछ मिनट बाद फिर देखें।',
  error: 'अपडेट नहीं देख सके। इंटरनेट जाँचें और फिर से कोशिश करें।',
  download: 'अपडेट डाउनलोड करें',
  reload: 'अपडेट के लिए रीलोड करें',
  updating: 'अपडेट हो रहा है…',
  updateNow: 'अभी अपडेट करें',
  requiredTitle: 'अपडेट ज़रूरी है',
  requiredAndroid:
    'Rangade Gymnasium ऐप का नया वर्ज़न ({version}) आ गया है। ऐप चलाते रहने के लिए इसे डाउनलोड करके इंस्टॉल करें। आपकी मेंबरशिप और पेमेंट सुरक्षित हैं — ये जिम के पास सेव हैं, इस फ़ोन पर नहीं।',
  requiredWeb: 'Rangade Gymnasium का नया वर्ज़न आ गया है। ऐप चलाते रहने के लिए अभी अपडेट करें — बस एक पल लगेगा।',
  installed: 'इंस्टॉल वर्ज़न {version}।',
  steps: {
    label: 'अपडेट कैसे इंस्टॉल करें',
    download: '{button} पर टैप करें। आपका ब्राउज़र {file} डाउनलोड करेगा।',
    open: 'डाउनलोड हुई फ़ाइल खोलें (नोटिफ़िकेशन से या Downloads फ़ोल्डर से) और {button} पर टैप करें।',
    openButton: 'अपडेट करें (Update)',
    unknownApps: 'अगर Android रोके, तो अपने ब्राउज़र के लिए {setting} चालू करें, फिर वापस आकर दोबारा कोशिश करें।',
    unknownAppsSetting: 'अनजान ऐप्स इंस्टॉल करें (Install unknown apps)',
    playProtect: 'अगर Play Protect चेतावनी दे, तो {button} पर टैप करें।',
    playProtectButton: 'More details → Install anyway',
  },
};
