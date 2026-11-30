import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

test("service worker hides another account's notifications and opens only Greybox pages", async () => {
    const handlers = {}, shown = [], opened = [], messages = []; let activeOwner = "owner", receipt;
    let windows = [{ url: "https://greybox.example/", postMessage: (value) => messages.push(value) }, { url: "https://other.example/", postMessage: () => assert.fail("Never message another origin") }];
    const context = vm.createContext({ URL, self: { location: { origin: "https://greybox.example" }, addEventListener: (name, callback) => { handlers[name] = callback; },
        registration: { showNotification: async (...args) => shown.push(args) }, clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) } } });
    vm.runInContext(await readFile(new URL("../../client/public/notification-sw.js", import.meta.url), "utf8"), context);
    context.readOwner = () => activeOwner;
    context.readReceipt = () => receipt;
    context.writeReceipt = (value) => { receipt = value; };
    vm.runInContext("ownerStore = async (mode, work) => work({ get: (key) => ({ result: key === 'uid' ? readOwner() : readReceipt() }), put: (value) => { writeReceipt(value); } })?.result", context);
    async function push(payload) { let work; handlers.push({ data: { json: () => payload }, waitUntil: (p) => { work = p; } }); await work; }
    await push({ uid: "other", title: "Private", kind: "alert" }); assert.equal(shown.length, 0); assert.equal(receipt, undefined);
    assert.equal(messages.length, 0);
    await push({ uid: "owner", title: "Own alert", body: "Hello", kind: "alert", tag: "one", alertId: "MTA:x&y/#1" }); assert.equal(shown.length, 1);
    assert.equal(receipt.title, "Own alert");
    assert.equal(messages.length, 0);
    async function queryReceipt(uid) { let work, response; handlers.message({ data: { type: "GREYBOX_DELIVERY_STATUS", uid }, ports: [{ postMessage: (value) => { response = value; } }], waitUntil: (p) => { work = p; } }); await work; return response.receipt; }
    assert.equal((await queryReceipt("owner")).title, "Own alert");
    assert.equal(await queryReceipt("other"), null);
    activeOwner = null; await push({ uid: "owner", title: "Logged out", kind: "alert" }); assert.equal(shown.length, 1);
    assert.equal(messages.length, 0);
    assert.equal(await queryReceipt("owner"), null);
    async function click(data) {
        let work;
        handlers.notificationclick({ notification: { close() {}, data }, waitUntil: p => { work = p; } });
        await work;
    }
    const data = shown[0][1].data;
    await click(data);
    assert.equal(messages.length, 0);
    activeOwner = "owner";
    windows[0].focus = async () => {};
    await click(data);
    assert.equal(messages[0].page, "status");
    assert.equal(messages[0].alertId, "MTA:x&y/#1");
    windows = [];
    await click(data);
    await click({ uid: "owner", kind: "alert", url: "https://evil.example" });
    await click({ uid: "owner", kind: "departure" });
    await click({ uid: "owner", kind: "test" });
    assert.deepEqual(opened, [
        "https://greybox.example/#status?alert=MTA%3Ax%26y%2F%231",
        "https://greybox.example/#status", "https://greybox.example/#saved", "https://greybox.example/#settings",
    ]);
});
