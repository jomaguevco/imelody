import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DesktopBuddy } from './mascot/DesktopBuddy';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('No se encontró #root');
const buddy = location.hash === '#dyli';
if (buddy) document.documentElement.classList.add('dyli-window');
createRoot(root).render(<React.StrictMode>{buddy ? <DesktopBuddy /> : <App />}</React.StrictMode>);
