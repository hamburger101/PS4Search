// Tiny shared reporter: report(name, status, detail) with status PASS/FAIL/INFO.
"use strict";
const results = [];
function report(name, status, detail = "") {
  results.push({name, status});
  let table = document.getElementById("results");
  if (!table) {
    table = document.createElement("table"); table.id = "results";
    table.innerHTML = "<thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody></tbody>";
    document.body.appendChild(table);
  }
  const row = table.tBodies[0].insertRow();
  row.insertCell().textContent = name;
  const cell = row.insertCell(); cell.textContent = status; cell.className = status;
  row.insertCell().textContent = String(detail);
  const summary = document.getElementById("summary");
  if (summary) {
    const pass = results.filter(r => r.status === "PASS").length, fail = results.filter(r => r.status === "FAIL").length;
    summary.textContent = pass + " passed, " + fail + " failed, " + (results.length - pass - fail) + " info";
  }
}
function check(name, fn, detail = "") {
  try { const ok = fn(); report(name, ok ? "PASS" : "FAIL", detail); }
  catch (error) { report(name, "FAIL", error && error.message || error); }
}
// Feature test for syntax: compile only, never run.
function syntax(name, source) {
  try { new Function(source); report(name, "PASS"); } catch (error) { report(name, "FAIL", error.message); }
}
// Logs media element events into the results table.
function watchVideo(video, label) {
  for (const type of ["loadedmetadata", "playing", "waiting", "error", "ended"]) {
    video.addEventListener(type, () => {
      if (type === "error") report(label + ": error", "FAIL", "code " + (video.error && video.error.code));
      else if (type === "loadedmetadata") report(label + ": metadata", "PASS", video.videoWidth + "x" + video.videoHeight + ", " + (isFinite(video.duration) ? video.duration.toFixed(1) + " s" : "live"));
      else if (type === "playing") report(label + ": playing", "PASS", "currentSrc " + (video.currentSrc || "").slice(0, 60));
      else report(label + ": " + type, "INFO");
    });
  }
}
