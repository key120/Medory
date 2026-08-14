import { describe, expect, it } from "vitest";
import type { MemberSummary } from "@medory/shared";
import { formValuesToCreateInput, formValuesToUpdateInput, memberToFormValues } from "./memberForm";

const member: MemberSummary = {
  id: "member-a",
  name: "妈妈",
  gender: "female",
  birth_date: "1965-04-03",
  height_cm: 162,
  weight_kg: 55.5,
  blood_type: "O",
  chronic_conditions: ["高血压", "2型糖尿病"],
  allergies: ["青霉素"],
  long_term_meds: ["二甲双胍"],
  notes: null,
  document_count: 0,
  conversation_count: 0,
  created_at: 1,
  updated_at: 1,
};

describe("memberToFormValues", () => {
  it("maps every member field into editable string values", () => {
    expect(memberToFormValues(member)).toEqual({
      name: "妈妈",
      gender: "female",
      birthDate: "1965-04-03",
      heightCm: "162",
      weightKg: "55.5",
      bloodType: "O",
      chronic: "高血压，2型糖尿病",
      allergies: "青霉素",
      meds: "二甲双胍",
    });
  });

  it("maps nullable fields to empty strings", () => {
    expect(
      memberToFormValues({
        ...member,
        gender: null,
        birth_date: null,
        height_cm: null,
        weight_kg: null,
        blood_type: null,
        chronic_conditions: [],
        allergies: [],
        long_term_meds: [],
      }),
    ).toEqual({
      name: "妈妈",
      gender: "",
      birthDate: "",
      heightCm: "",
      weightKg: "",
      bloodType: "",
      chronic: "",
      allergies: "",
      meds: "",
    });
  });
});

describe("formValuesToCreateInput", () => {
  it("trims and converts all populated fields", () => {
    expect(
      formValuesToCreateInput({
        name: " 妈妈 ",
        gender: "female",
        birthDate: "1965-04-03",
        heightCm: "162",
        weightKg: "55.5",
        bloodType: "O",
        chronic: "高血压, 2型糖尿病",
        allergies: "青霉素、花粉",
        meds: "二甲双胍，氯沙坦",
      }),
    ).toEqual({
      name: "妈妈",
      gender: "female",
      birth_date: "1965-04-03",
      height_cm: 162,
      weight_kg: 55.5,
      blood_type: "O",
      chronic_conditions: ["高血压", "2型糖尿病"],
      allergies: ["青霉素", "花粉"],
      long_term_meds: ["二甲双胍", "氯沙坦"],
    });
  });

  it("omits empty optional fields", () => {
    expect(
      formValuesToCreateInput({
        name: " 妈妈 ",
        gender: "",
        birthDate: "",
        heightCm: "",
        weightKg: "",
        bloodType: "",
        chronic: " , ， 、 ",
        allergies: "",
        meds: "",
      }),
    ).toEqual({ name: "妈妈" });
  });
});

describe("formValuesToUpdateInput", () => {
  it("uses null and empty arrays to clear optional profile fields", () => {
    expect(
      formValuesToUpdateInput({
        name: " 妈妈 ",
        gender: "",
        birthDate: "",
        heightCm: "",
        weightKg: "",
        bloodType: "",
        chronic: "",
        allergies: " , ， 、 ",
        meds: "",
      }),
    ).toEqual({
      name: "妈妈",
      gender: null,
      birth_date: null,
      height_cm: null,
      weight_kg: null,
      blood_type: null,
      chronic_conditions: [],
      allergies: [],
      long_term_meds: [],
    });
  });
});
