import type { ScannedField } from '../../models/field';

export function FieldInspector({ field }: { field: ScannedField }) {
  const metadata = {
    id: field.id, type: field.type, tagName: field.tagName, inputType: field.inputType, label: field.label,
    name: field.name, htmlId: field.htmlId, autocomplete: field.autocomplete, required: field.required,
    visible: field.visible, disabled: field.disabled, readOnly: field.readOnly, hasValue: field.hasValue,
    section: field.section, labelSource: field.labelSource, locators: field.locators, confidence: field.confidence,
    frameId: field.frameId, source: field.source, visibility: field.visibility, interactable: field.interactable,
    sectionId: field.sectionId, role: field.role, placeholder: field.placeholder, accessibleName: field.accessibleName,
    accessibleDescription: field.accessibleDescription, groupId: field.groupId, formId: field.formId, constraints: field.constraints,
    optionsStatus: field.optionsStatus, options: field.options, selectedOptionIds: field.selectedOptionIds,
    adapter: field.adapter,
  };
  return <details className="mt-2 text-xs">
    <summary className="cursor-pointer font-semibold text-slate-700">Field metadata</summary>
    <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-slate-100 p-2 whitespace-pre-wrap wrap-anywhere">{JSON.stringify(metadata, null, 2)}</pre>
  </details>;
}
