"""Controller ownership, durable original IDs and precise receipts; no game or credentials."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--jdk',type=Path,required=True)
parser.add_argument('--gson',type=Path,required=True)
parser.add_argument('--journal',type=Path,help='Native bridge JAR for speech journal integration tests')
args=parser.parse_args()
root=Path(__file__).resolve().parents[1]
exe='.exe' if os.name=='nt' else ''
with tempfile.TemporaryDirectory(prefix='maid-native-body-test-') as tmp:
    subprocess.run([str(args.jdk/'bin'/('javac'+exe)),'--release','21','-encoding','UTF-8','-cp',str(args.gson),'-d',tmp,
        str(root/'hybrid-src/local/tlmcompat/hybrid/MaidBodyControl.java'),str(root/'tests/MaidBodyControlTest.java'),
        str(root/'tests/CastPreDispatchTest.java'),str(root/'tests/LegacyCastAuditQa.java'),
        str(root/'hybrid-src/local/tlmcompat/hybrid/LegacyCastFailure.java'),str(root/'tests/LegacyCastFailureTest.java'),
        str(root/'hybrid-src/local/tlmcompat/hybrid/MaidPlayerProfiles.java'),str(root/'tests/MaidPlayerProfilesTest.java'),
        str(root/'hybrid-src/local/tlmcompat/hybrid/NpcVoiceEnvelopeStore.java'),str(root/'tests/NpcVoiceEnvelopeTest.java')],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.MaidBodyControlTest',str(Path(tmp)/'receipts')],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.CastPreDispatchTest',str(Path(tmp)/'cast-receipts')],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.LegacyCastAuditQa',str(Path(tmp)/'legacy-audit')],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.LegacyCastFailureTest'],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.MaidPlayerProfilesTest'],check=True)
    subprocess.run([str(args.jdk/'bin'/('java'+exe)),'-cp',tmp+os.pathsep+str(args.gson),'local.tlmcompat.hybrid.NpcVoiceEnvelopeTest',str(Path(tmp)/'dialogue-envelope')],check=True)
    if args.journal:
        cp = os.pathsep.join([tmp, str(args.gson), str(args.journal)])
        source = root / 'hybrid-src/local/tlmcompat/hybrid'
        subprocess.run([str(args.jdk/'bin'/('javac'+exe)), '--release', '21', '-encoding', 'UTF-8', '-proc:none',
                        '-cp', cp, '-d', tmp, str(source/'MaidShortReply.java'), str(source/'MaidReplyReceipt.java'),
                        str(root/'tests/MaidReplyReceiptTest.java')], check=True)
        subprocess.run([str(args.jdk/'bin'/('java'+exe)), '-cp', cp, 'local.tlmcompat.hybrid.MaidReplyReceiptTest',
                        str(Path(tmp)/'reply-receipts')], check=True)
