import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const origin = process.env.ATTENDANCE_HANDOFF_QA_ORIGIN || 'http://127.0.0.1:3047';
const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find((value) => existsSync(value));
assert.ok(executablePath, 'No se encontró Chrome o Edge.');

const browser = await chromium.launch({ headless: true, executablePath });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${response.url()}`);
  });
  const initial = await page.goto(origin, { waitUntil: 'networkidle', timeout: 60000 });
  assert.equal(initial?.status(), 200);
  const boot = await page.evaluate(async () => (await (await fetch('/api/registro?action=bootstrap')).json()).data);
  assert.equal(boot.demo, true, 'La prueba solo puede ejecutarse en demo local aislada.');
  const courseA = boot.courses.find((course) => course.code === '5A');
  const courseB = boot.courses.find((course) => course.code === '5B');
  assert.ok(courseA && courseB && courseA.students.length && courseB.students.length);
  const date = process.env.ATTENDANCE_HANDOFF_QA_DATE || '2026-11-18';
  const firstA = courseA.students[0];
  const firstB = courseB.students[0];
  const attendanceTab = page.getByRole('tab', { name: '1. Asistencia' });
  const behaviorTab = page.getByRole('tab', { name: /2\. Participación y comportamiento/ });
  const openCourse = async (code) => {
    await page.getByRole('button', { name: 'Ir a Inicio' }).click().catch(() => {});
    await page.locator('.course-card').filter({ hasText: code }).getByRole('button', { name: 'Asistencia' }).click();
    await page.getByRole('heading', { name: 'Registro de la clase' }).waitFor();
    await page.locator('input[type="date"]').fill(date);
  };
  const confirmAttendance = async (code) => {
    await page.getByRole('button', { name: 'Todos presentes' }).click();
    await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
    await page.getByRole('heading', { name: `Confirma la lista de ${code}` }).waitFor();
    await page.getByRole('button', { name: 'Confirmar asistencia', exact: true }).click();
    await page.getByText('Asistencia confirmada,', { exact: false }).waitFor();
  };
  const rate = async (student, participationLevel, behaviorLevel) => {
    await behaviorTab.click();
    await page.getByText('Valoración cualitativa del bloque', { exact: true }).waitFor();
    await page.getByRole('group', { name: `Participación ${student.name}` }).getByRole('button', { name: participationLevel }).click();
    await page.getByRole('group', { name: `Comportamiento y disciplina ${student.name}` }).getByRole('button', { name: behaviorLevel }).click();
    await page.getByText('Guardado en la cuenta', { exact: true }).waitFor({ timeout: 15000 });
  };
  const readAttendance = async (courseId) => page.evaluate(async ({ courseId, date }) => {
    const response = await fetch(`/api/registro?action=attendance&courseId=${encodeURIComponent(courseId)}&date=${date}&block=1`);
    if (!response.ok) throw new Error(`attendance read ${response.status}`);
    return (await response.json()).data;
  }, { courseId, date });

  await openCourse('5A');
  assert.equal(await attendanceTab.getAttribute('aria-selected'), 'true');
  await confirmAttendance('5A');
  await rate(firstA, 'D', 'A');
  const savedA = await readAttendance(courseA.id);
  const rowA = savedA.rows.find((row) => row.studentId === firstA.id);
  assert.equal(rowA.status, 'P');
  assert.ok(rowA.participation !== null);
  assert.equal(rowA.behavior, rowA.discipline);

  await openCourse('5B');
  assert.equal(await attendanceTab.getAttribute('aria-selected'), 'true');
  await confirmAttendance('5B');
  await rate(firstB, 'A', 'D');
  const savedB = await readAttendance(courseB.id);
  const rowB = savedB.rows.find((row) => row.studentId === firstB.id);
  assert.equal(rowB.status, 'P');
  assert.ok(rowB.participation !== null);
  assert.equal(rowB.behavior, rowB.discipline);

  await attendanceTab.click();
  await openCourse('5B');
  assert.equal(await attendanceTab.getAttribute('aria-selected'), 'true');
  await behaviorTab.click();
  assert.equal(await page.getByRole('group', { name: `Participación ${firstB.name}` }).getByRole('button', { name: 'A' }).getAttribute('aria-pressed'), 'true');
  await openCourse('5A');
  await behaviorTab.click();
  assert.equal(await page.getByRole('group', { name: `Participación ${firstA.name}` }).getByRole('button', { name: 'D' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(errors, [], 'La interfaz no produce errores de navegador ni respuestas 500.');
  console.log(JSON.stringify({ result: 'passed', isolatedDemo: true, date, courses: [courseA.code, courseB.code], confirmations: 2, qualitativeRowsSaved: 2, behaviorEqualsDiscipline: true, switchingCoursesVerified: true, browserErrors: 0 }, null, 2));
} finally {
  await browser.close();
}
