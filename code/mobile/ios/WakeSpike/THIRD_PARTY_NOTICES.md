# Third-party notices: iPhone wake word prototype

Only the prototype build (`.github/workflows/ios-wake-spike.yml`) contains the components below. The normal Lotties
app does not, so the generated `CREDITS.md` and `THIRD_PARTY_NOTICES.md` at the repository root do not list them
(they list what the app ships). The prototype shows this file and the licence texts of the three source projects on its
screen ("Licences").

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| Vosk API (Alpha Cephei) | commit `4ab9821510b488efb7740094714a130bd3545e90` (2026-10-15) | Apache-2.0 | https://github.com/alphacep/vosk-api |
| Kaldi, Alpha Cephei fork, branch `vosk` | commit `bc5baf14231660bd50b7d05788865b4ac6c34481` (2024-08-23) | Apache-2.0 | https://github.com/alphacep/kaldi |
| OpenFst 1.8.0, Alpha Cephei fork | commit `18e94e63870ebcf79ebb42b7035cd3cb626ec090` (2024-08-23) | Apache-2.0 | https://github.com/alphacep/openfst |
| Speech model `vosk-model-small-pt-0.3` (Alpha Cephei) | SHA-256 `6e1ce909032e1afa7a88e68a3d628ecafff302bdf195befab308826c395e93b7` | Apache-2.0 | https://alphacephei.com/vosk/models |
| Speech model `vosk-model-small-en-us-0.15` (Alpha Cephei) | SHA-256 `30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498` | Apache-2.0 | https://alphacephei.com/vosk/models |

The library is compiled from those commits without changes to their code. One build file is changed on the build
machine before compiling: OpenFst's `configure.ac` loses the automake option `-Werror` (automake warnings must not stop
the build). BLAS/LAPACK is Apple's Accelerate framework, part of iOS (not distributed). The models are bundled
unchanged (unpacked from the author's archives after the size, MD5 and SHA-256 checks).

Licensed under the Apache License, Version 2.0 (the "License"); you may not use these files except in compliance with
the License. You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0. Unless required by
applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
