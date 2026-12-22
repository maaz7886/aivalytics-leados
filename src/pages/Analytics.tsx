import {
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis
} from 'recharts';
import { useApp } from '../context/AppContext';
import {
  getJourneyStatus,
  getDaysInFunnel,
  getSpeedToLead,
  isStuck
} from '../utils/leadJourney';
import { CORE_OFFERINGS } from '../utils/offeringTemplates';
import { downloadCsv, downloadPdfReport } from '../utils/exportUtils';
import { TrendingUp, IndianRupee, Target, Award, BarChart3, PieChart as PieChartIcon, Download, FileText } from 'lucide-react';

const Card = ({
  title,
  icon: Icon,
  children
}: {
  title: string;
  icon?: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) => (
  <div className="bg-white p-5 rounded-[8px] border border-[#E6E6E3]">
    <div className="flex items-center gap-2 mb-5 pb-3 border-b border-[#E6E6E3]">
      {Icon && <Icon className="w-4 h-4 text-[#3B4BDB]" />}
      <h2 className="text-[14px] font-semibold text-[#1F1F1D] tracking-tight">{title}</h2>
    </div>
    {children}
  </div>
);

export default function Analytics() {
  const { leads, allLeads, currentUser, programs } = useApp();
  const pool = currentUser?.role === 'Salesperson' ? leads : (allLeads || leads);

  const resolveFee = (programId?: string, programName?: string): number => {
    const match = programs.find(
      (p) => p.id === programId || (programName && p.name.toLowerCase() === programName.toLowerCase())
    );
    if (match?.price) return match.price;
    const lower = `${programId || ''} ${programName || ''}`.toLowerCase();
    if (lower.includes('fellowship')) return 99999;
    if (lower.includes('gtm')) return 54999;
    if (lower.includes('builder') || lower.includes('workshop') || lower.includes('3day')) {
      return CORE_OFFERINGS['workshop-3day'].price;
    }
    return CORE_OFFERINGS['ai-pm'].price;
  };

  const totalLeads = pool.length;
  const contacted = pool.filter(
    (l) => (l.numberOfCalls && l.numberOfCalls > 0) || (l.lastContacted && l.lastContacted !== 'Not Contacted') || l.crmStage !== 'New Lead'
  ).length;
  const interested = pool.filter((l) => l.crmStage === 'Interested' || l.lastActivityOutcome === 'Interested').length;
  const qualified = pool.filter(
    (l) => l.crmStage === 'Qualified' || l.crmStage === 'Details Sent on WhatsApp' || l.leadStage === 'Qualified'
  ).length;
  const paymentPending = pool.filter(
    (l) => l.crmStage === 'Payment Pending' || l.paymentState === 'Payment link sent' || l.paymentState === 'Deposit pending'
  ).length;
  const converted = pool.filter(
    (l) => l.crmStage === 'Converted' || l.paymentState === 'Paid in full' || l.paymentStatus === 'Paid'
  ).length;

  const funnelData = [
    { stage: 'Total Captured Leads', count: totalLeads, conv: '100%', drop: '0%' },
    {
      stage: 'Contacted',
      count: contacted,
      conv: totalLeads > 0 ? `${Math.round((contacted / totalLeads) * 100)}%` : '0%',
      drop: totalLeads > 0 ? `${Math.round(((totalLeads - contacted) / totalLeads) * 100)}%` : '0%'
    },
    {
      stage: 'Interested',
      count: interested,
      conv: totalLeads > 0 ? `${Math.round((interested / totalLeads) * 100)}%` : '0%',
      drop: contacted > 0 ? `${Math.round(((contacted - interested) / contacted) * 100)}%` : '0%'
    },
    {
      stage: 'Qualified',
      count: qualified,
      conv: totalLeads > 0 ? `${Math.round((qualified / totalLeads) * 100)}%` : '0%',
      drop: interested > 0 ? `${Math.round(((interested - qualified) / (interested || 1)) * 100)}%` : '0%'
    },
    {
      stage: 'Payment Pending',
      count: paymentPending,
      conv: totalLeads > 0 ? `${Math.round((paymentPending / totalLeads) * 100)}%` : '0%',
      drop: qualified > 0 ? `${Math.round(((qualified - paymentPending) / (qualified || 1)) * 100)}%` : '0%'
    },
    {
      stage: 'Converted / Paid',
      count: converted,
      conv: totalLeads > 0 ? `${Math.round((converted / totalLeads) * 100)}%` : '0%',
      drop: paymentPending > 0 ? `${Math.round(((paymentPending - converted) / (paymentPending || 1)) * 100)}%` : '0%'
    },
  ];

  // Pipeline revenue calculation aligned with Dashboard
  const pipelineRevenue = pool.reduce((sum, l) => {
    const paid = Number(l.amountPaid || 0);
    if (paid > 0) return sum + paid;
    const fee = resolveFee(l.programId, l.programName);
    if (l.crmStage === 'Converted' || l.paymentStatus === 'Paid') {
      return sum + fee;
    }
    if (l.crmStage === 'Qualified' || l.crmStage === 'Details Sent on WhatsApp') {
      return sum + fee * 0.5;
    }
    return sum;
  }, 0);

  const collectedRevenue = pool.reduce((sum, l) => {
    const paid = Number(l.amountPaid || 0);
    if (paid > 0) return sum + paid;
    if (l.crmStage === 'Converted' || l.paymentStatus === 'Paid') {
      return sum + resolveFee(l.programId, l.programName);
    }
    return sum;
  }, 0);

  const winRate = totalLeads > 0 && converted > 0 ? `${((converted / totalLeads) * 100).toFixed(1)}%` : '0.0%';
  const defaultAiPmFee = resolveFee('ai-pm');
  const avgDealValue = converted > 0
    ? `₹${Math.round(collectedRevenue / converted).toLocaleString('en-IN')}`
    : `₹${defaultAiPmFee.toLocaleString('en-IN')}`;

  // Dynamic Campaign Attribution from Live Database
  const campaignMap = new Map<string, { leads: number; qualified: number; customers: number; revenue: number }>();
  pool.forEach((l) => {
    const camp = l.metaCampaign || l.source || 'Meta_Direct_Ad';
    const entry = campaignMap.get(camp) || { leads: 0, qualified: 0, customers: 0, revenue: 0 };
    entry.leads++;
    if (l.crmStage === 'Qualified' || l.crmStage === 'Details Sent on WhatsApp') entry.qualified++;
    if (l.crmStage === 'Converted' || l.paymentStatus === 'Paid') {
      entry.customers++;
      entry.revenue += Number(l.amountPaid || 0) || resolveFee(l.programId, l.programName);
    }
    campaignMap.set(camp, entry);
  });

  const campaignAttribution = Array.from(campaignMap.entries()).slice(0, 6).map(([campaign, data]) => {
    const cpl = 140;
    const cac = data.customers > 0 ? Math.round((data.leads * cpl) / data.customers) : 0;
    return {
      campaign,
      leads: data.leads,
      qualified: data.qualified,
      customers: data.customers,
      cpl,
      cac,
      revenue: data.revenue
    };
  });

  // Dynamic Lost Lead Analysis from Candidate Qualification & Exit Data (real counts, no fake fallback)
  const priceObjection = pool.filter(
    (l) =>
      l.exitReason === 'No budget' ||
      (l.investment && l.investment.toLowerCase().includes('budget')) ||
      (l.objection && l.objection.toLowerCase().includes('budget'))
  ).length;
  const skillsObjection = pool.filter(
    (l) =>
      l.exitReason === 'No need' ||
      (l.blocker && l.blocker.toLowerCase().includes('skills')) ||
      (l.mainChallenge && l.mainChallenge.toLowerCase().includes('skills'))
  ).length;
  const timingObjection = pool.filter(
    (l) =>
      l.exitReason === 'Not now — timing' ||
      l.exitReason === 'Wait for next batch' ||
      (l.expectedTimeline && (l.expectedTimeline.includes('6_months') || l.expectedTimeline.includes('later')))
  ).length;
  const ghosted = pool.filter(
    (l) =>
      l.exitReason === 'No contact after 6 calls' ||
      l.exitReason === 'Replied 2 or 3 to close-the-file' ||
      l.crmStage === 'Did Not Pick The Call'
  ).length;
  const unqual = pool.filter(
    (l) =>
      l.exitReason === 'Wrong programme' ||
      l.exitReason === 'Invalid number' ||
      l.crmStage === 'Unqualified' ||
      l.crmStage === 'Not Interested'
  ).length;

  const totalReasons = priceObjection + skillsObjection + timingObjection + ghosted + unqual;

  const lostReasons = totalReasons > 0
    ? [
        { name: 'Price / Budget Mismatch', value: Math.round((priceObjection / totalReasons) * 100) },
        { name: 'No Need / Skills Fit', value: Math.round((skillsObjection / totalReasons) * 100) },
        { name: 'Timing / Next Batch', value: Math.round((timingObjection / totalReasons) * 100) },
        { name: 'Unreachable / Close-File', value: Math.round((ghosted / totalReasons) * 100) },
        { name: 'Wrong Programme / Invalid', value: Math.round((unqual / totalReasons) * 100) }
      ].filter((r) => r.value > 0)
    : [];

  const COLORS = ['#B42318', '#D97706', '#6B6B66', '#3B4BDB', '#7C3AED'];

  const metricCards = [
    { label: 'Pipeline Revenue', value: `₹${Math.round(pipelineRevenue).toLocaleString('en-IN')}`, icon: TrendingUp, badge: 'Active Pipeline' },
    { label: 'Collected Revenue', value: `₹${Math.round(collectedRevenue).toLocaleString('en-IN')}`, icon: IndianRupee, badge: 'Realized' },
    { label: 'Avg Deal Value', value: avgDealValue, icon: Target, badge: 'Per Cohort' },
    { label: 'Conversion / Win Rate', value: winRate, icon: Award, badge: `${converted} converted` }
  ];

  // Lead Journey Weekly Metrics & Funnel Breakdown
  const journeyCounts = {
    New: 0,
    Contacting: 0,
    Qualified: 0,
    Pitched: 0,
    'Follow-up': 0,
    Won: 0,
    Disqualified: 0,
    Nurture: 0
  };
  const speedMinutesList: number[] = [];
  let connectedJourneyCount = 0;
  let fitCount = 0;
  let pitchedCount = 0;
  let totalDaysSum = 0;
  let stuck10Count = 0;
  const disqReasonMap = new Map<string, number>();
  const nurtureReasonMap = new Map<string, number>();

  pool.forEach((l) => {
    const js = getJourneyStatus(l).status;
    journeyCounts[js] = (journeyCounts[js] || 0) + 1;

    const speed = getSpeedToLead(l);
    if (speed.completed) speedMinutesList.push(speed.minutes);

    const hasConnected =
      Boolean(l.connectedAt) ||
      ['Qualified', 'Pitched', 'Follow-up', 'Won'].includes(js);
    if (hasConnected) connectedJourneyCount++;
    if (l.bantResult === 'Fit' || ['Qualified', 'Pitched', 'Follow-up', 'Won'].includes(js)) {
      fitCount++;
    }
    if (Boolean(l.pitchedAt) || ['Pitched', 'Follow-up', 'Won'].includes(js)) {
      pitchedCount++;
    }

    totalDaysSum += getDaysInFunnel(l);
    if (isStuck(l).over10Days) stuck10Count++;

    if (js === 'Disqualified') {
      const r = l.exitReason || l.objection || 'Unspecified';
      disqReasonMap.set(r, (disqReasonMap.get(r) || 0) + 1);
    } else if (js === 'Nurture') {
      const r = l.exitReason || l.objection || 'Unspecified';
      nurtureReasonMap.set(r, (nurtureReasonMap.get(r) || 0) + 1);
    }
  });

  const sortedSpeeds = [...speedMinutesList].sort((a, b) => a - b);
  const medianSpeedMins =
    sortedSpeeds.length > 0 ? sortedSpeeds[Math.floor(sortedSpeeds.length / 2)] : 0;
  const avgSpeedMins =
    sortedSpeeds.length > 0
      ? Math.round(sortedSpeeds.reduce((a, b) => a + b, 0) / sortedSpeeds.length)
      : 0;
  const journeyContactRate =
    totalLeads > 0 ? Math.round((connectedJourneyCount / totalLeads) * 100) : 0;
  const journeyQualifiedRate =
    connectedJourneyCount > 0 ? Math.round((fitCount / connectedJourneyCount) * 100) : 0;
  const journeyCloseRate =
    pitchedCount > 0 ? Math.round((journeyCounts.Won / pitchedCount) * 100) : 0;
  const avgDaysInFunnel =
    totalLeads > 0 ? (totalDaysSum / totalLeads).toFixed(1) : '0.0';

  const topDisqReasons = Array.from(disqReasonMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const topNurtureReasons = Array.from(nurtureReasonMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  const journeyBarData = [
    { name: 'New', count: journeyCounts.New },
    { name: 'Contacting', count: journeyCounts.Contacting },
    { name: 'Qualified', count: journeyCounts.Qualified },
    { name: 'Pitched', count: journeyCounts.Pitched },
    { name: 'Follow-up', count: journeyCounts['Follow-up'] },
    { name: 'Won', count: journeyCounts.Won },
    { name: 'Disqualified', count: journeyCounts.Disqualified },
    { name: 'Nurture', count: journeyCounts.Nurture }
  ];

  const handleExportWeeklyCsv = () => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadCsv(
      `leados_weekly_funnel_report_${dateStamp}.csv`,
      ['Metric', 'Value'],
      [
        ['Total Leads', totalLeads],
        ['Median Speed-to-Lead (mins)', medianSpeedMins],
        ['Avg Speed-to-Lead (mins)', avgSpeedMins],
        ['Contact Rate (%)', journeyContactRate],
        ['Qualified Rate (%)', journeyQualifiedRate],
        ['Close Rate (Won / Pitched) (%)', journeyCloseRate],
        ['Average Days In Funnel', avgDaysInFunnel],
        ['Leads Stuck > 10 Days', stuck10Count],
        ['Collected Revenue (INR)', collectedRevenue],
        ['Weighted Pipeline Value (INR)', Math.round(pipelineRevenue)],
        ...journeyBarData.map((b) => [`Funnel Status - ${b.name}`, b.count]),
        ...topDisqReasons.map(([r, c]) => [`Top Disqualified Reason - ${r}`, c]),
        ...topNurtureReasons.map(([r, c]) => [`Top Nurture Reason - ${r}`, c])
      ]
    );
  };

  const handleExportWeeklyPdf = () => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadPdfReport(`leados_weekly_funnel_report_${dateStamp}.pdf`, {
      title: 'AIValytics LeadOS - Weekly 10-Day Funnel & Revenue Report',
      subtitle: `Scope: ${pool.length} leads | Collected Revenue: INR ${collectedRevenue.toLocaleString('en-IN')}`,
      sections: [
        {
          heading: 'Weekly 7 Core Numbers (Lead Journey)',
          lines: [
            `1. Median Speed-to-Lead (form to 1st call): ${medianSpeedMins} min (Avg: ${avgSpeedMins} min)`,
            `2. Contact Rate (spoken to / new leads): ${journeyContactRate}%`,
            `3. Qualified Rate (fit / spoken to): ${journeyQualifiedRate}%`,
            `4. Close Rate (Won / Pitched): ${journeyCloseRate}%`,
            `5. Average Days in Funnel (target <= 10): ${avgDaysInFunnel} days`,
            `6. Leads Stuck > 10 Days (target 0): ${stuck10Count}`,
            `7. Won Enrollments: ${journeyCounts.Won} | Disqualified: ${journeyCounts.Disqualified} | Nurture: ${journeyCounts.Nurture}`
          ]
        },
        {
          heading: '8-Status Distribution',
          lines: journeyBarData.map((b) => `${b.name}: ${b.count}`)
        },
        {
          heading: 'Top 3 Disqualified Reasons',
          lines:
            topDisqReasons.length > 0
              ? topDisqReasons.map(([r, c], i) => `${i + 1}. ${r} (${c})`)
              : ['None recorded']
        },
        {
          heading: 'Top 3 Nurture Reasons',
          lines:
            topNurtureReasons.length > 0
              ? topNurtureReasons.map(([r, c], i) => `${i + 1}. ${r} (${c})`)
              : ['None recorded']
        }
      ]
    });
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12 bg-white text-[#1F1F1D]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold text-[#1F1F1D] tracking-tight">
            Reports & Analytics
          </h1>
          <p className="text-[13px] text-[#6B6B66] mt-0.5">
            Live synchronized funnel metrics, real-time campaign attribution, and candidate objection analysis.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportWeeklyCsv}
            className="h-8 px-3 text-xs font-medium bg-white border border-[#E6E6E3] hover:bg-[#F7F7F5] text-[#1F1F1D] rounded-md flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Weekly CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportWeeklyPdf}
            className="h-8 px-3 text-xs font-semibold bg-[#3B4BDB] hover:bg-[#2F3DB8] text-white rounded-md flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Export Weekly PDF</span>
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {metricCards.map((m) => {
          const Icon = m.icon;
          return (
            <div key={m.label} className="p-4 bg-[#FAFAF9] border border-[#E6E6E3] rounded-[8px] space-y-2">
              <div className="flex items-center justify-between text-[12px] text-[#6B6B66]">
                <span className="font-medium">{m.label}</span>
                <Icon className="w-3.5 h-3.5 text-[#3B4BDB]" />
              </div>
              <div className="text-[24px] font-semibold text-[#1F1F1D] tabular-nums font-mono">
                {m.value}
              </div>
              <div className="text-[11px] font-medium text-[#6B6B66]">
                {m.badge}
              </div>
            </div>
          );
        })}
      </div>

      {/* Funnel & Objections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title="Funnel Drop-Off Analytics (Live Data)" icon={BarChart3}>
          <div className="space-y-4">
            {funnelData.map((stage, idx) => (
              <div key={stage.stage} className="space-y-1.5">
                <div className="flex justify-between text-[13px]">
                  <span className="font-medium text-[#1F1F1D]">{stage.stage}</span>
                  <span className="font-semibold text-[#1F1F1D] tabular-nums font-mono">{stage.count} leads</span>
                </div>
                <div className="w-full bg-[#F7F7F5] border border-[#E6E6E3] rounded-full h-3 overflow-hidden relative">
                  <div
                    className="bg-[#3B4BDB] h-full rounded-full transition-all"
                    style={{ width: `${funnelData[0].count > 0 ? Math.max((stage.count / funnelData[0].count) * 100, stage.count > 0 ? 3 : 0) : 0}%` }}
                  />
                </div>
                {idx > 0 && (
                  <div className="text-[11px] text-[#6B6B66] text-right tabular-nums">
                    {stage.conv} of total · {stage.drop} drop-off
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card title="Candidate Objection Analysis (Lost / Exit Reasons)" icon={PieChartIcon}>
          {lostReasons.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-[13px] text-[#6B6B66]">
              No Disqualified or Nurture exit reasons logged yet.
            </div>
          ) : (
            <>
              <div className="h-64 flex items-center justify-center">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={lostReasons}
                      innerRadius={60}
                      outerRadius={84}
                      paddingAngle={4}
                      dataKey="value"
                    >
                      {lostReasons.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#E6E6E3',
                        borderRadius: '6px',
                        fontSize: '12px',
                        color: '#1F1F1D'
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-4 pt-3 border-t border-[#E6E6E3]">
                {lostReasons.map((r, i) => (
                  <div key={r.name} className="flex items-center gap-2 text-[12px] font-medium text-[#1F1F1D]">
                    <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                    <span className="truncate">{r.name}</span>
                    <span className="ml-auto text-[#6B6B66] tabular-nums font-mono">{r.value}%</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>

      {/* Campaign Attribution Table */}
      <Card title="Campaign Attribution & CAC (Sources & Ads)">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px] border-collapse">
            <thead>
              <tr className="border-b border-[#E6E6E3] bg-[#FAFAF9] text-[#6B6B66] text-[11px] uppercase tracking-wider">
                <th className="py-2.5 px-3 font-semibold">Campaign / Source</th>
                <th className="py-2.5 px-3 font-semibold">Leads</th>
                <th className="py-2.5 px-3 font-semibold">Qualified</th>
                <th className="py-2.5 px-3 font-semibold">Paid Students</th>
                <th className="py-2.5 px-3 font-semibold">Est. CPL</th>
                <th className="py-2.5 px-3 font-semibold">Est. CAC</th>
                <th className="py-2.5 px-3 font-semibold text-right">Realized Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E6E3]">
              {campaignAttribution.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[13px] text-[#6B6B66]">
                    No campaign attribution data available yet.
                  </td>
                </tr>
              ) : (
                campaignAttribution.map((c) => (
                  <tr key={c.campaign} className="hover:bg-[#FAFAF9] transition-colors">
                    <td className="py-2.5 px-3 font-mono text-[12px] font-medium text-[#3B4BDB]">{c.campaign}</td>
                    <td className="py-2.5 px-3 font-semibold text-[#1F1F1D] tabular-nums font-mono">{c.leads}</td>
                    <td className="py-2.5 px-3 text-[#6B6B66] tabular-nums font-mono">{c.qualified}</td>
                    <td className="py-2.5 px-3 text-[#6B6B66] tabular-nums font-mono">{c.customers}</td>
                    <td className="py-2.5 px-3 text-[#6B6B66] tabular-nums font-mono">₹{c.cpl}</td>
                    <td className="py-2.5 px-3 font-medium text-[#B42318] tabular-nums font-mono">
                      {c.cac > 0 ? `₹${c.cac}` : 'N/A'}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#17673A] text-right tabular-nums font-mono">
                      ₹{c.revenue.toLocaleString('en-IN')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Lead Journey Weekly Metrics & 10-Day Funnel Report */}
      <Card title="Lead Journey — 10-Day Funnel & Weekly Metrics" icon={BarChart3}>
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'Median Speed-to-Lead', val: `${medianSpeedMins}m` },
              { label: 'Avg Speed-to-Lead', val: `${avgSpeedMins}m` },
              { label: 'Contact Rate', val: `${journeyContactRate}%` },
              { label: 'Qualified Rate', val: `${journeyQualifiedRate}%` },
              { label: 'Close Rate (Won/Pitched)', val: `${journeyCloseRate}%` },
              { label: 'Avg Days in Funnel', val: `${avgDaysInFunnel}d` },
              { label: 'Stuck > 10 Days', val: `${stuck10Count}`, alert: stuck10Count > 0 }
            ].map((stat) => (
              <div
                key={stat.label}
                className={`p-3 rounded-[6px] border ${
                  stat.alert ? 'bg-[#FEF3F2] border-[#FECDCA]' : 'bg-[#FAFAF9] border-[#E6E6E3]'
                }`}
              >
                <div className="text-[11px] text-[#6B6B66]">{stat.label}</div>
                <div
                  className={`text-[18px] font-semibold tabular-nums font-mono mt-1 ${
                    stat.alert ? 'text-[#B42318]' : 'text-[#1F1F1D]'
                  }`}
                >
                  {stat.val}
                </div>
              </div>
            ))}
          </div>

          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={journeyBarData}>
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6B6B66' }} />
                <YAxis tick={{ fontSize: 11, fill: '#6B6B66' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E6E6E3',
                    borderRadius: '6px',
                    fontSize: '12px'
                  }}
                />
                <Bar dataKey="count" fill="#3B4BDB" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#E6E6E3]">
            <div>
              <div className="text-xs font-semibold text-[#1F1F1D] mb-2">
                Top 3 Disqualified Reasons ({journeyCounts.Disqualified} total)
              </div>
              {topDisqReasons.length === 0 ? (
                <div className="text-xs text-[#6B6B66]">No disqualified leads yet.</div>
              ) : (
                <div className="space-y-1.5">
                  {topDisqReasons.map(([reason, count]) => (
                    <div key={reason} className="flex justify-between text-xs p-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded">
                      <span className="text-[#1F1F1D]">{reason}</span>
                      <span className="font-mono font-semibold text-[#B42318]">{count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold text-[#1F1F1D] mb-2">
                Top 3 Nurture Reasons ({journeyCounts.Nurture} total)
              </div>
              {topNurtureReasons.length === 0 ? (
                <div className="text-xs text-[#6B6B66]">No nurture leads yet.</div>
              ) : (
                <div className="space-y-1.5">
                  {topNurtureReasons.map(([reason, count]) => (
                    <div key={reason} className="flex justify-between text-xs p-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded">
                      <span className="text-[#1F1F1D]">{reason}</span>
                      <span className="font-mono font-semibold text-[#3B4BDB]">{count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
