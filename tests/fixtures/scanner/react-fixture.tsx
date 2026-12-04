import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';

function ApplicantForm() {
  const [show, setShow] = useState(false);
  return h('form', null,
    h('label', null, 'Full name ', h('input', { defaultValue: 'Synthetic name', required: true })),
    h('label', null, 'Email ', h('input', { type: 'email' })),
    h('button', { type: 'button', onClick: () => setShow(!show) }, 'Toggle supplemental question'),
    show && h('label', null, 'React supplemental question ', h('textarea', { defaultValue: 'Synthetic answer' })),
    h('button', { type: 'submit' }, 'Submit application'),
  );
}

const root = document.getElementById('fixture');
if (root) createRoot(root).render(h(ApplicantForm));
