import { Navigate, Route, Routes } from 'react-router';
import { ImportPage } from './pages/ImportPage.tsx';
import { LibraryPage } from './pages/LibraryPage.tsx';
import { ProfilesPage } from './pages/ProfilesPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { TriagePage } from './pages/TriagePage.tsx';
import { useServerEvents } from './state/useServerEvents.ts';

export function App() {
  // One live connection for the whole app, whichever page is open.
  useServerEvents();
  return (
    <Routes>
      <Route path="/" element={<LibraryPage />} />
      <Route path="/p/:postKey" element={<LibraryPage />} />
      <Route path="import" element={<ImportPage />} />
      <Route path="profiles" element={<ProfilesPage />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="triage" element={<TriagePage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
