import { describe, expect, it } from "vitest";
import { classUpdatePreference, classUpdateReply, lessonsLine, renderClassTemplate } from "@/lib/class-updates";

describe("class update replies", () => {
  it("reads UPDATES … in plain words", () => {
    expect(classUpdatePreference("UPDATES OFF")).toBe("off");
    expect(classUpdatePreference("updates stop")).toBe("off");
    expect(classUpdatePreference("Updates first")).toBe("first_lesson");
    expect(classUpdatePreference("lesson updates first lesson")).toBe("first_lesson");
    expect(classUpdatePreference("UPDATES ALL")).toBe("every_lesson");
    expect(classUpdatePreference("updates every lesson please")).toBe("every_lesson");
    expect(classUpdatePreference("UPDATES EXCEPTIONS")).toBe("exceptions");
    expect(classUpdatePreference("updates")).toBeNull();
    expect(classUpdatePreference("STOP")).toBeNull(); // that's the wrap-up
    expect(classUpdatePreference("send me updates about fees")).toBeNull();
  });
  it("confirms in plain words, naming the children", () => {
    expect(classUpdateReply("first_lesson", ["Ada"])).toMatch(/^Done\. You'll get one message when Ada is in the first lesson/);
    expect(classUpdateReply("exceptions", ["Ada", "Tobi"])).toMatch(/Ada and Tobi miss a lesson/);
    expect(classUpdateReply("off", ["Ada"])).toMatch(/Sick bay visits and gate alerts still come/);
  });
});

describe("class update wording", () => {
  it("fills the school's template on one line, leaving unknown fields", () => {
    expect(renderClassTemplate("{first_name} is in {lesson},\n{time}. {other}", { first_name: "Ada", lesson: "Maths", time: "8:02 AM" })).toBe("Ada is in Maths, 8:02 AM. {other}");
  });
  it("groups lessons", () => {
    expect(lessonsLine("Ada", [{ lesson: "Maths", time: "8:02 AM" }, { lesson: "English", time: "9:05 AM" }])).toBe("Ada's lessons: Maths (8:02 AM), English (9:05 AM).");
    expect(lessonsLine("Ada", [])).toBe("");
  });
});
