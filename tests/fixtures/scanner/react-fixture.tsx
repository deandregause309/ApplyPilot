import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';

function ApplicantForm({ greenhouse, lever }: { greenhouse: boolean; lever: boolean }) {
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  const nameFields = greenhouse ? [
    h('label', { key: 'first' }, 'First name ', h('input', { id: 'first_name', required: true })),
    h('label', { key: 'last' }, 'Last name ', h('input', { id: 'last_name', required: true })),
  ] : h('label', null, 'Full name ', h('input', { name: 'name', defaultValue: lever ? '' : 'Synthetic name', required: true }));
  const action = greenhouse ? 'https://job-boards.greenhouse.io/fixture/jobs/603' :
    lever ? 'https://jobs.lever.co/fixture/01234567-89ab-cdef-0123-456789abcdef/apply' : null;
  return h('form', action ? { id: 'application-form', action,
    onSubmit: (event: { preventDefault(): void }) => event.preventDefault() } : null,
    nameFields,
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

function ControlledAnswer() {
  const [value, setValue] = useState('');
  const [revision, setRevision] = useState(0);
  return h('div', null,
    h('label', { htmlFor: 'phase8-controlled' }, 'Describe a technical challenge.'),
    h('textarea', { key: revision, id: 'phase8-controlled', value, required: true,
      onChange: (event: { currentTarget: HTMLTextAreaElement }) => setValue(event.currentTarget.value) }),
    h('output', { id: 'phase8-react-state' }, value),
    h('button', { type: 'button', id: 'phase8-rerender', onClick: () => setRevision(revision + 1) }, 'Replace textarea'),
  );
}

const root = document.getElementById('fixture');
function DocumentWidget() {
  const [filename, setFilename] = useState('');
  return h('div', { 'data-upload-widget': true, 'data-upload-status': filename ? 'complete' : undefined,
    'data-uploaded-filename': filename || undefined }, h('label', null, 'Cover letter ',
    h('input', { id: 'cover', type: 'file', accept: 'text/plain', onChange: (event: { currentTarget: HTMLInputElement }) =>
      setFilename(event.currentTarget.files?.[0]?.name ?? '') })), h('output', { id: 'selected-letter' }, filename));
}

if (root?.hasAttribute('data-documents')) createRoot(root).render(h(DocumentWidget));
else if (root) createRoot(root).render(root.hasAttribute('data-textarea') ? h(ControlledAnswer) : h(ApplicantForm, {
  greenhouse: root.hasAttribute('data-greenhouse'), lever: root.hasAttribute('data-lever'),
}));
