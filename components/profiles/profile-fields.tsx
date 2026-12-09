import {
  employmentTypes, salaryPeriods, skillCategories, workArrangements,
  type EmploymentEligibility, type JobPreferences, type PersonalInformation, type ProfessionalInformation, type Skills,
} from '../../models/profile';
import { AnswerField, Choices, NumberField, SelectField, TagField, TextField } from './controls';

export const fieldsGrid = 'grid gap-3 min-[430px]:grid-cols-2';

type StringKey<T> = { [K in keyof T]: T[K] extends string ? K : never }[keyof T];

export function TextFields<T>({ value, onChange, fields }: {
  value: T; onChange: (value: T) => void;
  fields: readonly [StringKey<T>, string, ('email' | 'tel' | 'url' | 'date' | 'multiline')?][];
}) {
  return fields.map(([key, label, type]) => <TextField key={String(key)} label={label} value={String(value[key])}
    type={type === 'multiline' ? undefined : type} multiline={type === 'multiline'}
    onChange={(text) => onChange({ ...value, [key]: text })} />);
}

export function PersonalFields({ value, onChange }: { value: PersonalInformation; onChange: (value: PersonalInformation) => void }) {
  return <div className={fieldsGrid}><TextFields value={value} onChange={onChange} fields={[
    ['legalFirstName', 'Legal first name'], ['middleName', 'Middle name'], ['legalLastName', 'Legal last name'],
    ['nameSuffix', 'Name suffix (optional)'],
    ['fullName', 'Full legal name (optional, in your preferred order)'],
    ['preferredName', 'Preferred name'], ['email', 'Email address', 'email'], ['countryCallingCode', 'Country calling code', 'tel'],
    ['phone', 'Phone number', 'tel'], ['addressLine1', 'Address line 1'], ['addressLine2', 'Address line 2'], ['city', 'City'],
    ['stateOrProvince', 'State or province'], ['postalCode', 'Postal code'], ['country', 'Country'],
  ]} /></div>;
}

export function ProfessionalFields({ value, onChange }: { value: ProfessionalInformation; onChange: (value: ProfessionalInformation) => void }) {
  return <div className="grid gap-3">
    <div className={fieldsGrid}><TextFields value={value} onChange={onChange} fields={[
      ['currentJobTitle', 'Current job title'], ['currentCompany', 'Current company'],
    ]} /></div>
    <TextField label="Professional summary" multiline value={value.summary} onChange={(summary) => onChange({ ...value, summary })} />
    <div className={fieldsGrid}>
      <NumberField label="Years of professional experience" value={value.yearsOfExperience} onChange={(yearsOfExperience) => onChange({ ...value, yearsOfExperience })} />
      <TextFields value={value} onChange={onChange} fields={[
        ['linkedInUrl', 'LinkedIn URL', 'url'], ['githubUrl', 'GitHub URL', 'url'], ['portfolioUrl', 'Portfolio URL', 'url'], ['websiteUrl', 'Personal website URL', 'url'],
        ['gitLabUrl', 'GitLab URL', 'url'], ['blogUrl', 'Professional blog URL', 'url'], ['otherProfessionalUrl', 'Other professional link', 'url'],
      ]} />
    </div>
  </div>;
}

export function SkillFields({ value, onChange }: { value: Skills; onChange: (value: Skills) => void }) {
  const categories = Object.keys(skillCategories) as (keyof Skills)[];
  return <div className={fieldsGrid}>{categories.map((key) => <TagField key={key} label={skillCategories[key]} values={value[key]}
    onChange={(tags) => onChange({ ...value, [key]: tags })} />)}</div>;
}

export function PreferenceFields({ value, onChange }: { value: JobPreferences; onChange: (value: JobPreferences) => void }) {
  return <div className={fieldsGrid}>
    <TagField label="Desired job titles" values={value.desiredJobTitles} onChange={(desiredJobTitles) => onChange({ ...value, desiredJobTitles })} />
    <TagField label="Preferred locations" values={value.preferredLocations} onChange={(preferredLocations) => onChange({ ...value, preferredLocations })} />
    <Choices label="Desired employment types" options={employmentTypes} values={value.employmentTypes} onChange={(types) => onChange({ ...value, employmentTypes: types })} />
    <Choices label="Preferred work arrangements" options={workArrangements} values={value.workArrangements} onChange={(arrangements) => onChange({ ...value, workArrangements: arrangements })} />
    <NumberField label="Expected salary minimum" value={value.salaryMinimum} onChange={(salaryMinimum) => onChange({ ...value, salaryMinimum })} />
    <NumberField label="Expected salary maximum" value={value.salaryMaximum} onChange={(salaryMaximum) => onChange({ ...value, salaryMaximum })} />
    <TextField label="Salary currency" value={value.salaryCurrency} onChange={(salaryCurrency) => onChange({ ...value, salaryCurrency })} />
    <SelectField label="Salary period" options={salaryPeriods} value={value.salaryPeriod} onChange={(salaryPeriod) => onChange({ ...value, salaryPeriod })} />
    <TextFields value={value} onChange={onChange} fields={[[ 'noticePeriod', 'Notice period' ], ['availableStartDate', 'Available start date', 'date']]} />
    <AnswerField label="Willing to relocate" value={value.willingToRelocate} onChange={(willingToRelocate) => onChange({ ...value, willingToRelocate })} />
    <AnswerField label="Willing to travel" value={value.willingToTravel} onChange={(willingToTravel) => onChange({ ...value, willingToTravel })} />
  </div>;
}

export function EligibilityFields({ value, onChange }: { value: EmploymentEligibility; onChange: (value: EmploymentEligibility) => void }) {
  return <div className={fieldsGrid}>
    <TextField label="Country of employment" value={value.employmentCountry} onChange={(employmentCountry) => onChange({ ...value, employmentCountry })} />
    <AnswerField label="Authorized to work in that country" value={value.authorizedToWork} onChange={(authorizedToWork) => onChange({ ...value, authorizedToWork })} />
    <AnswerField label="Requires visa sponsorship now" value={value.requiresSponsorshipNow} onChange={(requiresSponsorshipNow) => onChange({ ...value, requiresSponsorshipNow })} />
    <AnswerField label="Requires visa sponsorship in the future" value={value.requiresSponsorshipInFuture} onChange={(requiresSponsorshipInFuture) => onChange({ ...value, requiresSponsorshipInFuture })} />
    <div className="min-[430px]:col-span-2">
      <TextField label="Work authorization details" multiline value={value.details} onChange={(details) => onChange({ ...value, details })} />
    </div>
  </div>;
}
