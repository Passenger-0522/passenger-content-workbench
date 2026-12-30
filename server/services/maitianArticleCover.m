// Native cover compositor. Input is a local, reviewed frame and a short
// headline. The wide and square cards are laid out independently at 1x.
#import <AppKit/AppKit.h>
static NSColor *ink(CGFloat r, CGFloat g, CGFloat b, CGFloat a) {
  return [NSColor colorWithSRGBRed:r/255 green:g/255 blue:b/255 alpha:a];
}
static NSFont *font(CGFloat size) {
  return [NSFont fontWithName:@"PingFangSC-Semibold" size:size] ?: [NSFont boldSystemFontOfSize:size];
}
static NSDictionary *style(CGFloat size, NSColor *color) {
  return @{NSFontAttributeName:font(size),NSForegroundColorAttributeName:color};
}
static CGFloat width(NSString *s,CGFloat sz) {
  return [s sizeWithAttributes:style(sz, NSColor.whiteColor)].width;
}
static NSArray *lines(NSString *s,CGFloat max,CGFloat size) {
  NSMutableArray *rows=[NSMutableArray array];
  for(NSString *part in [s componentsSeparatedByString:@"|"]){
    NSMutableString *row=[NSMutableString string];
    for(NSUInteger i=0;i<part.length;){
      NSRange range=[part rangeOfComposedCharacterSequenceAtIndex:i];
      NSString *unit=[part substringWithRange:range]; i=NSMaxRange(range);
      if(row.length && width([row stringByAppendingString:unit],size)>max){
        [rows addObject:row.copy];[row setString:@""];
      }
      [row appendString:unit];
    }
    if(row.length)[rows addObject:row.copy];
  }
  return rows;
}
static void place(NSImage *image, NSRect dst) {
  NSSize s=image.size;
  // Leave the player controls and edge labels outside both cards.
  CGFloat f=MAX(dst.size.width/s.width,dst.size.height/s.height)*1.16;
  NSRect src=NSMakeRect((s.width-dst.size.width/f)/2,(s.height-dst.size.height/f)/2,dst.size.width/f,dst.size.height/f);
  [image drawInRect:dst fromRect:src operation:NSCompositingOperationSourceOver fraction:1.0];
}
static void card(BOOL square, NSImage *image, NSString *title, NSString *label) {
  CGFloat w=square?600:1410, x=square?38:64, limit=square?524:672;
  NSRect frame=NSMakeRect(0,0,w,600);
  [ink(15,21,26,1) setFill];NSRectFill(frame);
  place(image,square?frame:NSMakeRect(440,0,970,600));
  NSArray *colors=@[ink(10,17,22,.995),ink(10,17,22,.96),ink(10,17,22,.52),ink(10,17,22,.05)];
  CGFloat stops[]={0,square?.19:.315,.53,square?.86:.71};
  NSGradient *grad=[[NSGradient alloc] initWithColors:colors atLocations:stops colorSpace:[NSColorSpace sRGBColorSpace]];
  [grad drawInRect:frame angle:square?90:0];
  CGFloat sz=square?74:92;
  NSArray *rows=nil;
  do {
    rows=lines(title,limit,sz);
    if(rows.count<=3 && rows.count*sz*1.18<(square?248:330) && (rows.count==1||width(rows.lastObject,sz)>sz*1.18||sz<47))break;
    sz-=2;
  }while(sz>28);
  if(rows.count<1 || rows.count>4 || rows.count*sz*1.18>370)exit(6);
  CGFloat base=square?33:MAX(66,262-rows.count*sz*.55);
  CGFloat top=base+rows.count*sz*1.14;
  if(square && rows.count>2){
    NSGradient *fade=[[NSGradient alloc] initWithStartingColor:ink(8,15,22,.58) endingColor:ink(8,15,22,0)];
    [fade drawInRect:NSMakeRect(0,0,w,top+125) angle:90];
  }
  CGFloat y=top+(square?18:39);
  NSColor *accent=ink(255,185,77,1);
  [accent setFill];NSRectFill(NSMakeRect(x,y+5,45,5));
  [label drawAtPoint:NSMakePoint(x+60,y-8) withAttributes:style(square?21:24,accent)];
  for(NSUInteger i=0;i<rows.count;i++){
    NSString *line=rows[i];
    [line drawAtPoint:NSMakePoint(x,base+(rows.count-i-1)*sz*1.14) withAttributes:style(sz,ink(255,255,248,1))];
  }
}
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if(argc!=3)return 2;
    NSData *data=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
    NSDictionary *meta=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSImage *image=[[NSImage alloc] initWithContentsOfFile:@(argv[1])];
    if(!image||image.size.width<1||image.size.height<1||![meta[@"headline"] length])return 3;
    NSBitmapImageRep *bmp=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:2010 pixelsHigh:600 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    NSGraphicsContext *ctx=[NSGraphicsContext graphicsContextWithBitmapImageRep:bmp];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:ctx];ctx.imageInterpolation=NSImageInterpolationHigh;
    card(NO,image,meta[@"headline"],meta[@"label"]);
    NSAffineTransform *shift=[NSAffineTransform transform];[shift translateXBy:1410 yBy:0];[shift concat];
    card(YES,image,meta[@"headline"],meta[@"label"]);
    [NSGraphicsContext restoreGraphicsState];
    NSData *png=[bmp representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if(![png writeToFile:@(argv[2]) options:NSDataWritingWithoutOverwriting error:nil])return 5;
  }
  return 0;
}
