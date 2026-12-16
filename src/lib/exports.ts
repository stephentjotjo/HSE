import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { MergedSheItem, Project } from '../types/she';

export function exportSheIndexPdf(
  items: MergedSheItem[],
  project: Project | null,
  compliancePercent: number,
  licenseStatus: 'APPROVED' | 'DENIED'
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFillColor(76, 175, 80);
  doc.rect(0, 0, 297, 22, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.text('SHE FILE - LICENSE TO OPERATE AUDIT INDEX', 14, 11);
  doc.setFontSize(9);
  doc.text(
    `South Africa Construction Regulations 2014 | OHSA 85 of 1993 | COID | NEMA`,
    14,
    17
  );

  doc.setTextColor(34, 37, 40);
  doc.setFontSize(10);
  doc.text(`Project: ${project ? `${project.name} (${project.code})` : 'All Projects'}`, 14, 30);
  doc.text(`Location: ${project?.location || 'South Africa'}`, 14, 35);
  doc.text(`Overall Compliance: ${compliancePercent.toFixed(1)}%`, 190, 30);
  doc.setTextColor(licenseStatus === 'APPROVED' ? 22 : 220, licenseStatus === 'APPROVED' ? 163 : 38, licenseStatus === 'APPROVED' ? 74 : 38);
  doc.text(`License To Operate: ${licenseStatus}`, 190, 35);

  const rows = items.map((item, index) => [
    String(index + 1),
    item.code,
    item.section,
    item.name,
    item.regulationRef,
    item.required ? (item.critical ? 'Yes (Critical)' : 'Yes') : 'Optional',
    item.effectiveStatus.replace('_', ' '),
    item.expiryDate || 'N/A',
    item.fileName || '-',
  ]);

  autoTable(doc, {
    startY: 40,
    head: [['#', 'Code', 'Section', 'Requirement Name', 'Regulation Ref', 'Req.', 'Status', 'Expiry Date', 'Evidence File']],
    body: rows,
    styles: { fontSize: 7.5, cellPadding: 2 },
    headStyles: { fillColor: [34, 37, 40], textColor: [255, 255, 255] },
    alternateRowStyles: { fillColor: [248, 249, 250] },
    didParseCell(data) {
      if (data.section === 'body' && data.column.index === 6) {
        const val = String(data.cell.raw || '');
        if (val === 'COMPLETE') data.cell.styles.textColor = [22, 163, 74];
        else if (val === 'MISSING') data.cell.styles.textColor = [220, 38, 38];
        else if (val === 'EXPIRED') data.cell.styles.textColor = [234, 88, 12];
        else data.cell.styles.textColor = [202, 138, 4];
      }
    },
  });

  const safeCode = project?.code || 'ALL';
  doc.save(`SHE_File_Index_${safeCode}.pdf`);
}

function escapeXml(value: string): string {
  const str = String(value ?? '');
  const safeFormula = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return safeFormula
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportSheIndexExcel(
  items: MergedSheItem[],
  project: Project | null,
  compliancePercent: number,
  licenseStatus: 'APPROVED' | 'DENIED'
) {
  const headerRows = `
    <Row>
      <Cell ss:StyleID="Header"><Data ss:Type="String">#</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Code</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Section</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Requirement Name</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Regulation Reference</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Required</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Critical Gate</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Status</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Expiry Date</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Uploaded File</Data></Cell>
      <Cell ss:StyleID="Header"><Data ss:Type="String">Approved By</Data></Cell>
    </Row>`;

  const bodyRows = items
    .map(
      (item, idx) => `
    <Row>
      <Cell><Data ss:Type="Number">${idx + 1}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.code)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.section)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.name)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.regulationRef)}</Data></Cell>
      <Cell><Data ss:Type="String">${item.required ? 'Yes' : 'No'}</Data></Cell>
      <Cell><Data ss:Type="String">${item.critical ? 'Critical' : 'Standard'}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.effectiveStatus)}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.expiryDate || 'N/A')}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.fileName || '')}</Data></Cell>
      <Cell><Data ss:Type="String">${escapeXml(item.approvedBy || '')}</Data></Cell>
    </Row>`
    )
    .join('\n');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="13"/></Style>
  <Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#222528" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="SHE File Index">
  <Table>
   <Row><Cell ss:StyleID="Title"><Data ss:Type="String">SHE File Index - ${escapeXml(project?.name || 'Project')} (${escapeXml(project?.code || '')}) | Compliance: ${compliancePercent.toFixed(1)}% | License To Operate: ${licenseStatus}</Data></Cell></Row>
   <Row></Row>
   ${headerRows}
   ${bodyRows}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SHE_File_Index_${project?.code || 'ALL'}.xls`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
