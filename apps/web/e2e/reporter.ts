import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

export default class SafeReporter implements Reporter {
  private results: { title: string; status: string }[] = [];
  onTestEnd(test: TestCase, result: TestResult) {
    this.results.push({
      title: test.titlePath().join(" / "),
      status: result.status,
    });
    // Test titles are static. Never persist request/response, DOM, credentials or traces.
    console.log(`${result.status}: ${test.titlePath().join(" / ")}`);
    if (result.status !== "passed") {
      // The parent redacts local passwords and token-shaped strings before saving.
      for (const error of result.errors) console.log(error.message);
    }
  }
  onEnd(result: FullResult) {
    const directory = process.env.DAY20_PRIVATE_DIR;
    if (!directory) throw new Error("Missing private result directory");
    writeFileSync(
      resolve(directory, "browser-result.json"),
      JSON.stringify(
        {
          status: result.status,
          test_count: this.results.length,
          tests: this.results,
          viewport_widths: [1365, 390],
          runtime: "isolated production Next.js",
          synthetic_api: false,
          browser: "headless Google Chrome",
          traces_saved: false,
        },
        null,
        2,
      ),
    );
  }
}
