import React, { useRef } from 'react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

interface CertificateData {
  studentName: string;
  courseName: string;
  completionDate: string; // e.g. "22-Jan"
  completionYear: string; // e.g. "2026"
  issueDate: string; // e.g. "Mar 4 2026"
}

export const generateCertificatePDF = async (data: CertificateData) => {
  const element = document.getElementById('certificate-template');
  if (!element) return;

  // Temporarily show the template for capturing
  element.style.display = 'block';
  
  try {
    const canvas = await html2canvas(element, {
      scale: 3, // Higher scale for better quality
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff'
    });
    
    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'px',
      format: [canvas.width / 3, canvas.height / 3]
    });
    
    pdf.addImage(imgData, 'PNG', 0, 0, canvas.width / 3, canvas.height / 3);
    pdf.save(`Certificate_${data.studentName.replace(/\s+/g, '_')}.pdf`);
  } catch (error) {
    console.error('Error generating PDF:', error);
  } finally {
    element.style.display = 'none';
  }
};

export const CertificateTemplate: React.FC<{ data: CertificateData }> = ({ data }) => {
  return (
    <div 
      id="certificate-template" 
      style={{ 
        display: 'none', 
        width: '1123px', // A4 Landscape width at 96 DPI
        height: '794px',  // A4 Landscape height at 96 DPI
        position: 'fixed',
        top: '-9999px',
        left: '-9999px',
        backgroundColor: 'white',
        backgroundImage: 'url("https://ais-dev-bbdqaxqenudemst3gz5aes-226935907951.asia-southeast1.run.app/api/files/cortex-step-97-image-1.png")',
        backgroundSize: '100% 100%',
        backgroundRepeat: 'no-repeat',
        boxSizing: 'border-box',
        color: 'black'
      }}
    >
      <div className="relative w-full h-full">
        {/* Name: 新細明體 36pt */}
        <div 
          className="absolute w-full" 
          style={{ 
            top: '265px', 
            left: '0', 
            textAlign: 'center',
            fontFamily: '"PMingLiU", "MingLiU", "Microsoft JhengHei", serif',
            fontSize: '36pt',
            fontWeight: 'bold',
            letterSpacing: '0.05em'
          }}
        >
          {data.studentName}
        </div>

        {/* Course: Noteworthy 36pt */}
        <div 
          className="absolute w-full" 
          style={{ 
            top: '485px', 
            left: '0', 
            textAlign: 'center',
            fontFamily: '"Noteworthy", "Caveat", cursive',
            fontSize: '36pt',
            fontWeight: 'bold',
            letterSpacing: '-0.02em'
          }}
        >
          {data.courseName}
        </div>

        {/* Year & Date: Arial 18pt */}
        <div 
          className="absolute w-full flex justify-center items-center" 
          style={{ 
            top: '598px', 
            left: '0',
            fontFamily: 'Arial, sans-serif',
            fontSize: '18pt',
            fontWeight: 'bold'
          }}
        >
          <div className="flex items-center" style={{ marginLeft: '140px' }}>
            <span className="w-32 text-center">{data.completionYear}</span>
            <span className="w-48 text-center" style={{ marginLeft: '65px' }}>{data.completionDate}</span>
          </div>
        </div>

        {/* Issue Date: 新細明體 9.5pt */}
        <div 
          className="absolute" 
          style={{ 
            bottom: '112px', 
            left: '272px',
            fontFamily: '"PMingLiU", "MingLiU", "Microsoft JhengHei", serif',
            fontSize: '9.5pt',
            fontWeight: 'bold',
            color: '#444'
          }}
        >
          {data.issueDate}
        </div>
      </div>
    </div>
  );
};
