import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build as bundleCli } from "esbuild";
import builder from "electron-builder";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";
import desktop from "../package.json" with { type: "json" };

if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Build the portable executable on Windows x64.");
}

const desktopDirectory = path.resolve(import.meta.dirname, "..");
const release = path.join(desktopDirectory, "release");
mkdirSync(release, { recursive: true });
const staging = mkdtempSync(path.join(release, "portable-build-"));
const runtimeName = "UAssetRuntime";
const cliName = "uasset-reader-cli.cjs";
const outputName = "UAssetReader.exe";

try {
    const cli = path.join(staging, cliName);
    await bundleCli({
        entryPoints: [path.join(import.meta.dirname, "cli.mjs")],
        outfile: cli,
        bundle: true,
        format: "cjs",
        platform: "node",
        target: "node24",
        define: { "import.meta.dirname": "__dirname" }
    });

    const electronOutput = path.join(staging, "electron");
    const archiveName = "runtime.zip";
    await builder.build({
        projectDir: desktopDirectory,
        publish: "never",
        targets: builder.Platform.WINDOWS.createTarget(["zip"], builder.Arch.x64),
        config: {
            ...desktop.build,
            directories: { output: electronOutput },
            artifactName: archiveName,
            win: { ...desktop.build.win, executableName: runtimeName },
            extraResources: [...desktop.build.extraResources, { from: cli, to: cliName }]
        }
    });

    const runtimeArchive = path.join(staging, archiveName);
    renameSync(path.join(electronOutput, archiveName), runtimeArchive);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(runtimeArchive)) {
        hash.update(chunk);
    }
    const runtimeID = hash.digest("hex").slice(0, 32);
    const launcherName = "launcher_windows.go";
    copyFileSync(path.join(desktopDirectory, "portable", launcherName), path.join(staging, launcherName));
    const output = path.join(staging, outputName);
    const linkerOptions = "-s -w -X main.g_RuntimeID=" + runtimeID +
        " -X main.g_RuntimeName=" + runtimeName + ".exe -X main.g_CliName=" + cliName;
    execFileSync("go", ["build", "-trimpath", "-ldflags", linkerOptions, "-o", output, launcherName], {
        cwd: staging,
        env: { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0" },
        stdio: "inherit",
        windowsHide: true
    });

    const executable = NtExecutable.from(readFileSync(output));
    const resources = NtExecutableResource.from(executable);
    const version = Resource.VersionInfo.createEmpty();
    const language = { lang: 1033, codepage: 1200 };
    version.lang = language.lang;
    version.setFileVersion(desktop.version);
    version.setProductVersion(desktop.version);
    version.setStringValues(language, { ProductName: desktop.build.productName, FileDescription: desktop.description });
    version.outputToResourceEntries(resources.entries);
    const icon = path.join(electronOutput, ".icon-ico", "icon.ico");
    if (existsSync(icon)) {
        const images = Data.IconFile.from(readFileSync(icon)).icons.map(function image(entry) { return entry.data; });
        Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, language.lang, images);
    }
    resources.outputResource(executable);
    writeFileSync(output, Buffer.from(executable.generate()));

    const probe = path.join(staging, "probe-cache");
    const foundVersion = execFileSync(output, ["--version"], {
        env: { ...process.env, LOCALAPPDATA: probe }, encoding: "utf8", windowsHide: true, timeout: 60000
    }).trim();
    if (foundVersion !== desktop.version) {
        throw new Error("The portable launcher returned an unexpected version: " + foundVersion);
    }
    const guide = path.join(staging, "README.md");
    copyFileSync(path.join(desktopDirectory, "portable", "README.md"), guide);
    renameSync(output, path.join(release, outputName));
    renameSync(guide, path.join(release, "README.md"));
    console.log("Built " + path.join(release, outputName) + " and README.md");
} finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
