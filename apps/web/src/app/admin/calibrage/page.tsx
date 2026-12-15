'use client';

import { useState } from 'react';
import { RequireAuth } from '@/components/require-auth';
import { Badge, Card, ErrorNotice, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useLoad } from '@/lib/hooks';

interface Agreement { count: number; bias: number | null; meanGap: number | null; within2: number | null; sameLevel: number | null }
interface Row extends Agreement { label: string }
interface Report {
  minReliable: number;
  overall: Agreement;
  byGrader: Row[];
  byExercise: Row[];
  byMonth: Row[];
  widestGaps: { id: string; exercise: string; grader: string; ai: number; human: number; gap: number; at: string }[];
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)} %`);
const pts = (v: number | null, sign = false) => (v === null ? '—' : `${sign && v > 0 ? '+' : ''}${v.toLocaleString('fr-FR')} pt`);

/** Reading guide: the targets an examiner would accept for an indicative mark out of 20. */
function verdict(a: Agreement, min: number) {
  if (!a.count) return null;
  if (a.count < min) return <Badge tone="gold">Indicatif : moins de {min} copies</Badge>;
  const ok = (a.meanGap ?? 99) <= 2 && Math.abs(a.bias ?? 99) <= 1 && (a.within2 ?? 0) >= 0.7;
  return ok ? <Badge tone="ok">Fiable</Badge> : <Badge tone="maple">À recalibrer</Badge>;
}

function Table({ title, rows, min }: { title: string; rows: Row[]; min: number }) {
  if (!rows.length) return null;
  return (
    <Card>
      <h2 className="font-semibold text-navy-900">{title}</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2"></th><th>Copies</th><th>Biais de l’IA</th><th>Écart moyen</th><th>À 2 points près</th><th>Même niveau</th><th></th></tr>
          </thead>
          <tbody>{rows.map((r) => (
            <tr key={r.label} className="border-t border-line">
              <td className="py-2 font-medium">{r.label}</td><td>{r.count}</td><td>{pts(r.bias, true)}</td><td>{pts(r.meanGap)}</td>
              <td>{pct(r.within2)}</td><td>{pct(r.sameLevel)}</td><td>{verdict(r, min)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </Card>
  );
}

function Calibration() {
  const [days, setDays] = useState('');
  const report = useLoad(() => api.get<Report>(`/admin/calibration${days ? `?days=${days}` : ''}`), [days]);
  const r = report.data;
  return (
    <>
      <PageHeader
        title="Calibrage de l’IA"
        subtitle="Chaque copie notée par un correcteur certifié est comparée à la note de l’IA sur la même copie. À montrer à l’examinateur FEI pour valider ou corriger les consignes de l’IA."
        actions={(
          <Select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="">Depuis le début</option>
            <option value="30">30 derniers jours</option>
            <option value="90">90 derniers jours</option>
            <option value="365">12 derniers mois</option>
          </Select>
        )}
      />
      {report.loading ? <Spinner /> : !r ? <ErrorNotice error={report.error} /> : r.overall.count === 0 ? (
        <Card><p className="text-sm text-muted">Aucune copie n’a encore été notée à la fois par l’IA et par un correcteur. Les comparaisons apparaîtront ici dès les premières corrections humaines (option Premium Pro).</p></Card>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card><p className="text-xs uppercase text-muted">Copies comparées</p><p className="mt-1 text-2xl font-bold text-navy-900">{r.overall.count}</p><div className="mt-1">{verdict(r.overall, r.minReliable)}</div></Card>
            <Card><p className="text-xs uppercase text-muted">Biais de l’IA</p><p className="mt-1 text-2xl font-bold text-navy-900">{pts(r.overall.bias, true)}</p><p className="text-xs text-muted">au-dessus de 0 : l’IA note trop large</p></Card>
            <Card><p className="text-xs uppercase text-muted">Écart moyen</p><p className="mt-1 text-2xl font-bold text-navy-900">{pts(r.overall.meanGap)}</p><p className="text-xs text-muted">sur 20, objectif : 2 points ou moins</p></Card>
            <Card><p className="text-xs uppercase text-muted">Même niveau CECR</p><p className="mt-1 text-2xl font-bold text-navy-900">{pct(r.overall.sameLevel)}</p><p className="text-xs text-muted">{pct(r.overall.within2)} des notes à 2 points près</p></Card>
          </div>
          <Table title="Par version de l’IA (modèle et consignes)" rows={r.byGrader} min={r.minReliable} />
          <Table title="Par exercice" rows={r.byExercise} min={r.minReliable} />
          <Table title="Par mois" rows={r.byMonth} min={r.minReliable} />
          <Card>
            <h2 className="font-semibold text-navy-900">Plus grands écarts</h2>
            <p className="text-sm text-muted">Les copies à relire en priorité avec l’examinateur pour ajuster les consignes.</p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase text-muted"><tr><th className="py-2">Corrigée le</th><th>Exercice</th><th>Version de l’IA</th><th>Note IA</th><th>Note correcteur</th><th>Écart</th></tr></thead>
                <tbody>{r.widestGaps.map((g) => (
                  <tr key={g.id} className="border-t border-line">
                    <td className="py-2 whitespace-nowrap">{date(g.at)}</td><td>{g.exercise}</td><td className="text-xs">{g.grader}</td>
                    <td>{g.ai}/20</td><td>{g.human}/20</td><td className="font-semibold">{pts(g.gap, true)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}

export default function CalibrationPage() {
  return <RequireAuth roles={['admin']}><Calibration /></RequireAuth>;
}
