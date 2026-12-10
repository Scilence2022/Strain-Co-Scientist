import type { HostPresetId } from './domain'

export type DownloadableGemHost = Exclude<HostPresetId, 'custom' | 'agnostic'>

interface GemModelReference {
  name: string
  strain?: string
  sourceUrl: string
  downloadUrl: string
  filename: string
  sizeBytes: number
  sha256: string
}

export const GEM_MODELS: Record<DownloadableGemHost, GemModelReference> = {
  ecoli: {
    name: 'iML1515',
    strain: 'K-12 MG1655',
    sourceUrl: 'https://bigg.ucsd.edu/models/iML1515',
    downloadUrl: 'https://bigg.ucsd.edu/static/models/iML1515.xml',
    filename: 'iML1515.xml',
    sizeBytes: 11412293,
    sha256: '9c772d44ca43350e40dc7ee86c7aa148796856be1eea45e5406c6df8f7dcde28'
  },
  scerevisiae: {
    name: 'Yeast-GEM 9.1.1',
    strain: 'S288C',
    sourceUrl: 'https://github.com/SysBioChalmers/yeast-GEM/releases/tag/v9.1.1',
    downloadUrl: 'https://raw.githubusercontent.com/SysBioChalmers/yeast-GEM/2d594ae1c4a2d550ccef120d96a58c7bbf586255/model/yeast-GEM.xml',
    filename: 'yeast-GEM-9.1.1.xml',
    sizeBytes: 11568534,
    sha256: '30842b15eefb0ef7e36cbdea86a9efddfacf69a871c8b054165faa9af9f6c8eb'
  },
  cglutamicum: {
    name: 'iCGB21FR',
    strain: 'ATCC 13032',
    sourceUrl: 'https://www.biomodels.org/MODEL2102050001',
    // The mirror's standalone SBML is byte-identical to iCGB21FR.xml in the published OMEX archive.
    downloadUrl: 'https://raw.githubusercontent.com/BenMoser/c-glutamicum-fba-reconstruction/55a4753f8b74aa3854eec2338cd1317ecbb7de85/data/iCGB21FR.xml',
    filename: 'iCGB21FR.xml',
    sizeBytes: 7063555,
    sha256: '0e92b450de71e640cf649be67e8ba38f3df02884e42ff7d6e760291819708439'
  },
  bsubtilis: {
    name: 'iYO844',
    strain: '168',
    sourceUrl: 'https://bigg.ucsd.edu/models/iYO844',
    downloadUrl: 'https://bigg.ucsd.edu/static/models/iYO844.xml',
    filename: 'iYO844.xml',
    sizeBytes: 6207610,
    sha256: '28e4ca32d412102481ac29f84b0267b1449108bbf1fa6efc604794b4a93b9740'
  },
  pputida: {
    name: 'iJN1463',
    strain: 'KT2440',
    sourceUrl: 'https://bigg.ucsd.edu/models/iJN1463',
    downloadUrl: 'https://bigg.ucsd.edu/static/models/iJN1463.xml',
    filename: 'iJN1463.xml',
    sizeBytes: 10702784,
    sha256: 'd573833328ffae0dfa752a1fa3262ed939ed5862288beab287fca30d0fefb4a1'
  },
  ppastoris: {
    name: 'iMT1026 v3.0',
    sourceUrl: 'https://www.biomodels.org/MODEL1612130000',
    downloadUrl: 'https://www.biomodels.org/model/download/MODEL1612130000?filename=MODEL1612130000_url.xml',
    filename: 'iMT1026v3.xml',
    sizeBytes: 4591922,
    sha256: '55b0e634d25ee0970103ae905e8c33ccb23377f464461181411930c9c998ad01'
  }
}

export const GEM_MODEL_HOSTS = Object.keys(GEM_MODELS) as DownloadableGemHost[]
