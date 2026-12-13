import React from 'react';
import { createRoot } from 'react-dom/client';
import AdminApp from './AdminApp.jsx';
import '../../styles.css';
import '../../design-system/master-rebuild.css';
import '../../design-system/admin.css';
import '../../utils/registerSw.js';

createRoot(document.getElementById('root')).render(
  <React.StrictMode><AdminApp/></React.StrictMode>
);
