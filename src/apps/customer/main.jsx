import React from 'react';
import { createRoot } from 'react-dom/client';
import CustomerApp from './CustomerApp.jsx';
import '../../styles.css';
import '../../design-system/master-rebuild.css';
import '../../utils/registerSw.js';

createRoot(document.getElementById('root')).render(
  <React.StrictMode><CustomerApp/></React.StrictMode>
);
