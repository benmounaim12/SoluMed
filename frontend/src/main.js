// Polices embarquées (aucun appel à Google Fonts : fonctionne aussi hors ligne)
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import { createApp } from 'vue';
import App from './App.vue';
import router from './router.js';
import './styles.css';

createApp(App).use(router).mount('#app');
