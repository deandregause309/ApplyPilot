import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AsyncSelect from 'react-select/async';

const technology = [
  { value: 'javascript', label: 'JavaScript' }, { value: 'java', label: 'Java' },
  { value: 'typescript', label: 'TypeScript' },
];
type Technology = (typeof technology)[number];

function DropdownFixture() {
  const [skills, setSkills] = useState<readonly Technology[]>([technology[0]!]);
  const [employment, setEmployment] = useState('');
  return <>
    <label htmlFor="react-select-fixture-skills-input">Technical skills</label>
    <AsyncSelect<Technology, true> instanceId="fixture-skills" inputId="react-select-fixture-skills-input"
      classNamePrefix="fixture-choice" name="technicalSkills" isMulti isClearable defaultOptions={technology}
      menuPortalTarget={document.body} value={skills} onChange={setSkills}
      loadOptions={(query) => new Promise((resolve) => setTimeout(() => {
        const diagnostic = document.getElementById('dropdown-react-queries');
        if (diagnostic) diagnostic.textContent += `|${query}`;
        resolve(technology.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase())));
      }, 70))} />
    <output id="dropdown-react-queries" hidden />
    <output id="dropdown-react-skills">{skills.map(({ label }) => label).join('|')}</output>
    <label htmlFor="dropdown-react-employment">Desired employment type</label>
    <select id="dropdown-react-employment" value={employment} onChange={(event) => setEmployment(event.target.value)}>
      <option value="">Choose an option</option>
      <option value="full">Full time</option>
      <option value="part">Part time</option>
    </select>
    <output id="dropdown-react-state">{employment}</output>
  </>;
}

const target = document.getElementById('react-dropdown-fixture');
if (target) createRoot(target).render(<DropdownFixture />);
