import { expect, test } from "@playwright/test";
import { compareFixture } from "../../../../tools/fakes/src/compare-fixture";
import { axeViolations, settleColorScheme, shellSession } from "../harness";

/** Set to a folder to save screenshots for review. */
const SHOTS = process.env.ZOLTBOT_SHOTS;

test("Sidebar rail holds the page buttons and stays when the sidebar hides", async ({ page }) => {
  const fixture = await compareFixture();
  const shell = await shellSession(fixture.daemon);
  try {
    await shell.service.createBot({ profileId: "profile", title: "Release notes" });
    await shell.open(page);
    const sidebar = page.getByRole("complementary", { name: "Bot navigation" });
    const rail = page.getByRole("navigation", { name: "Pages" });

    // The rail holds the pages and the list keeps only agents.
    await expect(rail).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Map" })).toHaveCount(0);
    await expect(rail.getByRole("button", { name: "Tasks" })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    if (SHOTS) {
      await settleColorScheme(page, "dark");
      await page.screenshot({ path: `${SHOTS}/rail-dark.png` });
      await settleColorScheme(page, "light");
      await page.screenshot({ path: `${SHOTS}/rail-light.png` });
    }

    // A rail button opens its page.
    await rail.getByRole("button", { name: "Tasks" }).click();
    await expect(rail.getByRole("button", { name: "Tasks" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Hiding the sidebar leaves the rail.
    await sidebar.getByRole("button", { name: "Hide sidebar" }).click();
    await expect(sidebar).toBeHidden();
    await expect(rail).toBeVisible();
    await rail.getByRole("button", { name: "Map" }).click();
    await expect(rail.getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/rail-collapsed.png` });
    await page
      .getByRole("main", { name: "Map" })
      .getByRole("button", { name: "Show sidebar" })
      .click();
    await expect(sidebar).toBeVisible();

    expect(shell.errors).toEqual([]);
  } finally {
    await shell.close();
    await fixture.close();
  }
});
