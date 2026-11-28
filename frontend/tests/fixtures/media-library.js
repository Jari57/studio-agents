import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import MediaLibrary from '../../src/components/MediaLibrary.jsx';

function Fixture() {
  const [message, setMessage] = useState('');
  return React.createElement(React.Fragment, null,
    React.createElement(MediaLibrary, { authToken: 'local-test', user: { uid: 'local-test' }, toast: { success: setMessage, error: setMessage } }),
    React.createElement('output', null, message));
}

const mount = document.createElement('div');
document.body.replaceChildren(mount);
createRoot(mount).render(React.createElement(Fixture));
