import { useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import type { PcReport } from '../lib/types'
import { formatMemory, formatSize } from '../lib/format'

const LEVEL = { weak: 'Слабый компьютер', medium: 'Средний компьютер', strong: 'Мощный компьютер' } as const

/** Проверка компьютера в помощнике (ROADMAP 46). Данные остаются на этом компьютере. */
export function PcCheck() {
  const [report, setReport] = useState<PcReport | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api
      .pcCheck()
      .then((r) => active && setReport(r))
      .catch((e) => active && setError((e as Error).message))
    return () => {
      active = false
    }
  }, [])

  if (error) return <p>Не удалось проверить компьютер: {error}</p>
  if (!report) return <p>Проверяем компьютер…</p>
  const rows: [string, string][] = [
    ['Процессор', [report.cpu, `потоков: ${report.cores}`].filter(Boolean).join(', ')],
    ['Память', `${formatMemory(report.memoryMb)}, сборкам — до ${formatMemory(report.recommendedMemoryMb)}`],
    ...report.gpus.map(
      (g): [string, string] => [
        'Видеокарта',
        [g.name, g.driverDate && `драйвер от ${g.driverDate.split('-').reverse().join('.')}`].filter(Boolean).join(', '),
      ],
    ),
    ['Java', report.java.length ? `${report.java.join(', ')} уже скачаны` : 'скачается при первом запуске'],
    ...(report.free !== null ? [['Диск', `свободно ${formatSize(report.free)}`] as [string, string]] : []),
  ]
  return (
    <div className="pc-check">
      <strong>{LEVEL[report.level]}</strong>
      <p>{report.summary}</p>
      <dl>
        {rows.map(([name, value], i) => (
          <div key={i}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {report.advice.length > 0 && (
        <ul>
          {report.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      <small>Оценка примерная: FPS зависит от модов и настроек. Данные не покидают этот компьютер.</small>
    </div>
  )
}
