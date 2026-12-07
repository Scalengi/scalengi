#!/usr/bin/env python3
"""Real native format/lint controls, no wrapper success masking."""
import subprocess
subprocess.run(['cargo','fmt','--check'],check=True)
subprocess.run(['cargo','clippy','--locked','--all-targets','--','-D','warnings'],check=True)
