import type { CreateMemberInput, MemberSummary, UpdateMemberInput } from "@medory/shared";

export interface MemberFormValues {
  name: string;
  gender: "" | "male" | "female" | "other";
  birthDate: string;
  heightCm: string;
  weightKg: string;
  bloodType: "" | "A" | "B" | "AB" | "O";
  chronic: string;
  allergies: string;
  meds: string;
}

export const EMPTY_MEMBER_FORM: MemberFormValues = {
  name: "",
  gender: "",
  birthDate: "",
  heightCm: "",
  weightKg: "",
  bloodType: "",
  chronic: "",
  allergies: "",
  meds: "",
};

function nullableString(value: string | number | null): string {
  return value === null ? "" : String(value);
}

function joinList(values: string[]): string {
  return values.join("，");
}

function splitList(value: string): string[] {
  return value
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function memberToFormValues(member: MemberSummary): MemberFormValues {
  return {
    name: member.name,
    gender: member.gender ?? "",
    birthDate: member.birth_date ?? "",
    heightCm: nullableString(member.height_cm),
    weightKg: nullableString(member.weight_kg),
    bloodType: member.blood_type ?? "",
    chronic: joinList(member.chronic_conditions),
    allergies: joinList(member.allergies),
    meds: joinList(member.long_term_meds),
  };
}

export function formValuesToCreateInput(values: MemberFormValues): CreateMemberInput {
  const input: CreateMemberInput = { name: values.name.trim() };

  if (values.gender) input.gender = values.gender;
  if (values.birthDate) input.birth_date = values.birthDate;
  if (values.heightCm) input.height_cm = Number(values.heightCm);
  if (values.weightKg) input.weight_kg = Number(values.weightKg);
  if (values.bloodType) input.blood_type = values.bloodType;

  const chronic = splitList(values.chronic);
  if (chronic.length) input.chronic_conditions = chronic;

  const allergies = splitList(values.allergies);
  if (allergies.length) input.allergies = allergies;

  const meds = splitList(values.meds);
  if (meds.length) input.long_term_meds = meds;

  return input;
}

export function formValuesToUpdateInput(values: MemberFormValues): UpdateMemberInput {
  return {
    name: values.name.trim(),
    gender: values.gender || null,
    birth_date: values.birthDate || null,
    height_cm: values.heightCm ? Number(values.heightCm) : null,
    weight_kg: values.weightKg ? Number(values.weightKg) : null,
    blood_type: values.bloodType || null,
    chronic_conditions: splitList(values.chronic),
    allergies: splitList(values.allergies),
    long_term_meds: splitList(values.meds),
  };
}
