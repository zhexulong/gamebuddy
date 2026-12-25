"""Stage the guest-side real-page journey into the Windows Sandbox shared folder.

The driver is Playwright against the guest's own Edge; node.exe and playwright-core are copied from the repository's
own generation/install so the clean guest needs neither Node nor a package manager.
"""

import pathlib
import shutil


def stage_ui_loop(share, repository_root):
    here = pathlib.Path(__file__).resolve().parent
    ui_loop = here / "ui-loop"
    driver = ui_loop / "driver.mjs"
    loop_script = ui_loop / "ui-loop.ps1"
    if not driver.is_file():
        raise SystemExit("absent:{} (cannot stage ui loop)".format(driver))
    if not loop_script.is_file():
        raise SystemExit("absent:{} (cannot stage ui loop)".format(loop_script))
    ui_root = share / "ui"
    if ui_root.exists():
        shutil.rmtree(ui_root)
    (ui_root / "node_modules").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(driver, ui_root / "driver.mjs")
    shutil.copyfile(loop_script, share / "ui-loop.ps1")

    node_candidates = [
        *sorted(repository_root.glob("host/dist-*/generations/*/runtime/node.exe")),
        pathlib.Path(r"D:\Program Files\nodejs\node.exe"),
        pathlib.Path(r"C:\Program Files\nodejs\node.exe"),
    ]
    node = next(
        (candidate for candidate in node_candidates if candidate.is_file()), None
    )
    if node is None:
        raise SystemExit("absent:portable node.exe (cannot stage ui loop)")
    shutil.copyfile(node, ui_root / "node.exe")

    playwright_candidates = [
        *sorted(repository_root.glob("dialogue-web/node_modules/playwright-core")),
        *sorted(
            repository_root.glob(
                "node_modules/.pnpm/playwright-core@*/node_modules/playwright-core"
            )
        ),
    ]
    playwright = next(
        (candidate for candidate in playwright_candidates if candidate.is_dir()), None
    )
    if playwright is None:
        raise SystemExit("absent:playwright-core (cannot stage ui loop)")
    shutil.copytree(
        playwright, ui_root / "node_modules" / "playwright-core", dirs_exist_ok=True
    )
    print(
        "staged ui loop:",
        "driver.mjs, ui-loop.ps1, node.exe ({:.1f} MB), playwright-core".format(
            (ui_root / "node.exe").stat().st_size / (1024 * 1024)
        ),
    )
