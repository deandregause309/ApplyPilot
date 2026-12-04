import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';

function ApplicantForm() {
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  return h('form', null,
    h('label', null, 'Full name ', h('input', { defaultValue: 'Synthetic name', required: true })),
    h('label', null, 'Email ', h('input', { id: 'react-email', type: 'email', value: email,
      onChange: (event: { currentTarget: HTMLInputElement }) => setEmail(event.currentTarget.value) })),
    h('label', { htmlFor: 'react-country' }, 'Country'),
    h('select', { id: 'react-country', value: country, onChange: (event: { currentTarget: HTMLSelectElement }) => setCountry(event.currentTarget.value) },
      h('option', { value: '' }, 'Choose an option'), h('option', { value: 'us' }, 'USA')),
    h('output', { id: 'react-state' }, email + '|' + country),
    h('button', { type: 'button', onClick: () => setShow(!show) }, 'Toggle supplemental question'),
    show && h('label', null, 'React supplemental question ', h('textarea', { defaultValue: 'Synthetic answer' })),
    h('button', { type: 'submit' }, 'Submit application'),
  );
}

const root = document.getElementById('fixture');
if (root) createRoot(root).render(h(ApplicantForm));
