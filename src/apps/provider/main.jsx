import React from 'react';
import { createRoot } from 'react-dom/client';
import ProviderApp from './ProviderApp.jsx';
import '../../styles.css';
import '../../design-system/master-rebuild.css';
import '../../design-system/provider.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode><ProviderApp/></React.StrictMode>
);
