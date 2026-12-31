import assert from "node:assert/strict";
import { test } from "node:test";
import { PathPolicyError, WebDavPathPolicy } from "../src/policy/path-policy.ts";

const policy = () => new WebDavPathPolicy({
  baseUrl: "https://webdav.example.invalid:8443/dav/files/demo/",
  root: "/Vault/Business ideas/",
});

test("root is scoped below the configured endpoint; child segments are encoded exactly once", () => {
  const p = policy();
  assert.equal(p.rootUrl(), "https://webdav.example.invalid:8443/dav/files/demo/Vault/Business%20ideas/");
  assert.equal(p.childUrl("Agriculture/Ægg 🥚.md"),
    p.rootUrl() + "Agriculture/%C3%86gg%20%F0%9F%A5%9A.md");
  assert.equal(p.childUrl("Cafe\u0301.md"), p.rootUrl() + "Cafe%CC%81.md");
  assert.equal(p.childUrl("Research #1?.txt"), p.rootUrl() + "Research%20%231%3F.txt");
  assert.equal(p.childUrl("Research", true), p.rootUrl() + "Research/");
});

test("endpoint directory and root slash conventions", () => {
  const p = new WebDavPathPolicy({baseUrl: "https://EXAMPLE.invalid/dav/A%20B", root: "/Root"});
  assert.equal(p.rootUrl(), "https://example.invalid/dav/A%20B/Root/");
  assert.equal(new WebDavPathPolicy({baseUrl: "https://example.invalid", root: "/"}).rootUrl(),
    "https://example.invalid/");
});

for (const path of [
  "", "/", "/absolute.md", "folder/", "a//b", ".", "..", "../secret.md",
  "dir/../../sibling.md", "../Business ideas-other/note.md", "a/./b",
  "a\\b", "https://other.invalid/file.md", "//other.invalid/file.md",
  "C:/file.md", "%2e%2e/file.md", "%252e%252e/file.md", "a%2fb.md",
  "a%5cb.md", "a%25b.md", "a\u0000.md", "a\r\n.md", "a\u007f.md",
  "a\u0085.md", "\ud800.md", "a/.. /secret", " a.md", "a.md ",
  "a/．．/secret", "a／b.md", "a：b.md", "a％b.md", "a.txt.", "a/..;x/secret.md", "a;param.md",
  "a".repeat(4097),
]) {
  test("rejects unsafe child: " + JSON.stringify(path).slice(0, 90), () => {
    assert.throws(() => policy().childUrl(path), {
      name: "PathPolicyError", code: "INVALID_PATH", message: "INVALID_PATH",
    });
  });
}

for (const root of ["", "relative", "//", "/../", "/a//b", "/a/%2e%2e", "/a/./", "/a\\b", "/a/.. "]) {
  test("rejects invalid root: " + JSON.stringify(root), () => {
    assert.throws(() => new WebDavPathPolicy({baseUrl:"https://example.invalid/dav/", root}),
      {name: "PathPolicyError", code: "INVALID_ROOT"});
  });
}

for (const baseUrl of [
  "http://example.invalid/", "ftp://example.invalid/", "//example.invalid/",
  "https://user:dummy@example.invalid/", "https://example.invalid/?q=1",
  "https://example.invalid/#", "https://example.invalid/?",
  "https://example.invalid/dav/../private", "https://example.invalid/dav/%2e%2e/private",
  "https://example.invalid/dav/%252e%252e", "https://example.invalid/a%2fb",
  "https://example.invalid/a%5cb", "https://example.invalid/a//b",
  "https://example.invalid/a\\b", "https://example.invalid/%FF",
  "https://%65xample.invalid/", "https://example.invalid:99999/",
  "https:///dav", " https://example.invalid/", "https://example.invalid/a\n",
]) {
  test("rejects unsafe endpoint: " + JSON.stringify(baseUrl), () => {
    assert.throws(() => new WebDavPathPolicy({baseUrl, root:"/safe"}),
      {name:"PathPolicyError", code:"INVALID_ENDPOINT", message:"INVALID_ENDPOINT"});
  });
}

test("errors never include supplied configuration or path values", () => {
  try {
    new WebDavPathPolicy({baseUrl:"https://user:synthetic-secret@example.invalid/", root:"/safe"});
    assert.fail("expected rejection");
  } catch (error) {
    assert.ok(error instanceof PathPolicyError);
    assert.equal(error.message, "INVALID_ENDPOINT");
  }
});

test("valid relative paths cannot switch origin or reach a prefix sibling", () => {
  const p = policy();
  const root = new URL(p.rootUrl());
  for (const path of ["Business ideas-other/note.md", "a#b?c.md", "ä/中文.md", "!(x).md"]) {
    const target = new URL(p.childUrl(path));
    assert.equal(target.origin, root.origin);
    assert.ok(target.pathname.startsWith(root.pathname));
    assert.equal(target.search, "");
    assert.equal(target.hash, "");
  }
});
