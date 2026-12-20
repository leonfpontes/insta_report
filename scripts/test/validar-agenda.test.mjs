import { test } from "node:test";
import assert from "node:assert/strict";
import { validar } from "../validar-agenda.mjs";

const existe = (m) => !m.includes("falta");
const base = { id: "a", conta: "GiraHub", quando: "2026-12-09T19:00:00-03:00", status: "agendado" };
const agenda = (...posts) => ({ contas: { GiraHub: { status: "ativa" }, pontes_brain: { status: "pausada" } }, posts });
const um = (p) => validar(agenda({ ...base, ...p }), existe);

test("post certo passa", () => {
  assert.deepEqual(um({ formato: "reel", midia: ["midia/girahub/x.mp4"], capa: "midia/girahub/x.jpg", legenda: "oi" }), []);
  assert.deepEqual(um({ formato: "story-video", midia: ["midia/stories/x.mp4"] }), []);
  assert.deepEqual(um({ formato: "carrossel", midia: ["midia/a.jpg", "midia/b.jpg"], legenda: "oi" }), []);
});
test("caminho com instagram/ duplicado é barrado (stories de 05 a 07/12)", () => {
  assert.match(um({ formato: "story-video", midia: ["instagram/midia/stories/x.mp4"] })[0], /sem "instagram\/"/);
});
test("arquivo que não existe é barrado", () => {
  assert.match(um({ formato: "story", midia: ["midia/falta.jpg"] })[0], /não existe/);
});
test("formato e mídia que não combinam são barrados", () => {
  assert.equal(um({ formato: "reel", midia: ["midia/x.jpg"], legenda: "oi" }).length, 1);
  assert.equal(um({ formato: "story", midia: ["midia/x.mp4"] }).length, 1);
  assert.equal(um({ formato: "carrossel", midia: ["midia/a.jpg"], legenda: "oi" }).length, 1);
  assert.equal(um({ formato: "post", midia: ["midia/a.png"], legenda: "oi" }).length, 1);
});
test("legenda, conta, data e id repetido", () => {
  assert.match(um({ formato: "post", midia: ["midia/a.jpg"] })[0], /sem legenda/);
  assert.match(um({ formato: "story", midia: ["midia/a.jpg"], conta: "outra" })[0], /conta desconhecida/);
  assert.match(um({ formato: "story", midia: ["midia/a.jpg"], quando: "2026-12-09 19:00" })[0], /quando inválido/);
  const p = { ...base, formato: "story", midia: ["midia/a.jpg"] };
  assert.match(validar(agenda(p, p), existe)[0], /id repetido/);
});
test("conta precisa de status ativa ou pausada", () => {
  const p = { ...base, formato: "story", midia: ["midia/a.jpg"] };
  for (const status of [undefined, "Ativa", "pausado", ""]) {
    const erros = validar({ contas: { GiraHub: { status }, pontes_brain: { status: "pausada" } }, posts: [p] }, existe);
    assert.equal(erros.length, 1, String(status));
    assert.match(erros[0], /^conta GiraHub: status/);
  }
});
test("post já publicado não é cobrado", () => {
  assert.deepEqual(um({ status: "publicado", formato: "story", midia: ["instagram/velho.jpg"] }), []);
});
