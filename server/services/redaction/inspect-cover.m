// Reads an in-memory raster on stdin. No path, recognized text, barcode value or
// original pixels are logged or saved. The parent checks the private pipe only.
#import <Foundation/Foundation.h>
#import <Vision/Vision.h>

int main(void) {
  @autoreleasepool {
    NSData *image = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    if (!image.length) return 2;
    VNRecognizeTextRequest *text = [VNRecognizeTextRequest new];
    text.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    text.usesLanguageCorrection = NO;
    text.recognitionLanguages = @[@"zh-Hans", @"en-US"];
    VNDetectBarcodesRequest *codes = [VNDetectBarcodesRequest new];
    codes.symbologies = @[VNBarcodeSymbologyQR, VNBarcodeSymbologyAztec,
                          VNBarcodeSymbologyDataMatrix, VNBarcodeSymbologyPDF417];
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:image options:@{}];
    NSError *error = nil;
    if (![handler performRequests:@[codes, text] error:&error]) return 3;
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    for (VNRecognizedTextObservation *row in text.results) {
      NSString *value = [row topCandidates:1].firstObject.string;
      if (value.length) [lines addObject:value];
    }
    NSDictionary *result = @{@"lines":lines, @"codes":@(codes.results.count)};
    NSData *output = [NSJSONSerialization dataWithJSONObject:result options:0 error:&error];
    if (!output) return 4;
    [[NSFileHandle fileHandleWithStandardOutput] writeData:output];
  }
  return 0;
}
